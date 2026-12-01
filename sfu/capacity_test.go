package main

import (
	"context"
	"fmt"
	"net"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func TestMediaCapacity(t *testing.T) {
	if os.Getenv("MEETING_SFU_LOAD_TEST") != "1" {
		t.Skip("set MEETING_SFU_LOAD_TEST=1 to run 200 clients on loopback")
	}
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	clientAPI, err := newAPI(settings)
	if err != nil {
		t.Fatal(err)
	}
	udp, err := openMediaSocket("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	mux := webrtc.NewICEUDPMux(nil, udp)
	t.Cleanup(func() { _ = mux.Close() })
	settings.SetICEUDPMux(mux)
	serverAPI, err := newAPI(settings)
	if err != nil {
		t.Fatal(err)
	}
	worker := &service{rooms: make(map[string]mediaRoom), api: serverAPI}
	ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
	defer cancel()

	client := func() *webrtc.PeerConnection {
		t.Helper()
		pc, err := clientAPI.NewPeerConnection(webrtc.Configuration{BundlePolicy: webrtc.BundlePolicyMaxBundle})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pc.Close() })
		return pc
	}
	exchange := func(pc *webrtc.PeerConnection, in request) {
		t.Helper()
		offer, err := pc.CreateOffer(nil)
		if err != nil {
			t.Fatal(err)
		}
		complete := webrtc.GatheringCompletePromise(pc)
		if err := pc.SetLocalDescription(offer); err != nil {
			t.Fatal(err)
		}
		select {
		case <-complete:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		in.Room, in.Offer = "load-room", *pc.LocalDescription()
		t.Cleanup(func() { worker.remove(in.Room, in.Peer, nil) })
		out, err := worker.negotiate(ctx, in)
		if err != nil {
			t.Fatalf("%s %s: %v", in.Kind, in.Peer, err)
		}
		if len(out.Audio) != len(in.Audio) || len(out.Video) != len(in.Video) {
			t.Fatalf("%s incomplete selection: %v/%v", in.Peer, out.Audio, out.Video)
		}
		if err := pc.SetRemoteDescription(out.Answer); err != nil {
			t.Fatal(err)
		}
	}

	total, publisherCount, receiveTracks := 200, 30, 1
	for _, parameter := range []struct {
		name string
		dest *int
		min  int
		max  int
	}{
		{"MEETING_SFU_LOAD_PARTICIPANTS", &total, 2, maxParticipants},
		{"MEETING_SFU_LOAD_PUBLISHERS", &publisherCount, 2, maxParticipants},
		{"MEETING_SFU_LOAD_TRACKS", &receiveTracks, 1, maxVideoTracks},
	} {
		if value := os.Getenv(parameter.name); value != "" {
			number, err := strconv.Atoi(value)
			if err != nil || number < parameter.min || number > parameter.max {
				t.Fatalf("%s must be between %d and %d", parameter.name, parameter.min, parameter.max)
			}
			*parameter.dest = number
		}
	}
	if publisherCount > total || receiveTracks >= publisherCount {
		t.Fatal("publishers must fit in the room and exceed the number of received tracks")
	}
	trackSets := make([][2]*webrtc.TrackLocalStaticRTP, publisherCount)
	for i := range trackSets {
		pc := client()
		peer := fmt.Sprint(i)
		for kind, codec := range []webrtc.RTPCodecCapability{opus, vp8} {
			track, err := webrtc.NewTrackLocalStaticRTP(codec, fmt.Sprint(kind), peer)
			if err != nil {
				t.Fatal(err)
			}
			transceiver, err := pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
			if err != nil {
				t.Fatal(err)
			}
			go drainFeedback(transceiver.Sender())
			trackSets[i][kind] = track
		}
		exchange(pc, request{Peer: peer, Kind: "publish"})
	}

	packets := make([][2]atomic.Uint32, total)
	receivedTracks := make([][2]atomic.Uint32, total)
	for i := range total {
		pc := client()
		for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
			for range receiveTracks {
				if _, err := pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
					t.Fatal(err)
				}
			}
		}
		pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
			kind := 0
			if track.Kind() == webrtc.RTPCodecTypeVideo {
				kind = 1
			}
			for received := false; ; received = true {
				if _, _, err := track.ReadRTP(); err != nil {
					return
				}
				if !received {
					receivedTracks[i][kind].Add(1)
				}
				packets[i][kind].Add(1)
			}
		})
		sources := make([]string, receiveTracks)
		for index := range sources {
			sources[index] = fmt.Sprint((i + index + 1) % publisherCount)
		}
		exchange(pc, request{Peer: fmt.Sprint(i), Kind: "subscribe", Audio: sources, Video: sources})
	}

	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	audioPayload, videoPayload := make([]byte, 80), make([]byte, 900)
	for sequence := 1; sequence <= 350; sequence++ {
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-ticker.C:
		}
		for _, tracks := range trackSets {
			for kind, payload := range [][]byte{audioPayload, videoPayload} {
				step := []int{960, 1800}[kind]
				_ = tracks[kind].WriteRTP(&rtp.Packet{
					Header:  rtp.Header{Version: 2, SequenceNumber: uint16(sequence), Timestamp: uint32(sequence * step), Marker: true},
					Payload: payload,
				})
			}
		}
	}
	var served, minAudio, minVideo = 0, uint32(350 * receiveTracks), uint32(350 * receiveTracks)
	for i := range packets {
		audio, video := packets[i][0].Load(), packets[i][1].Load()
		if audio >= uint32(100*receiveTracks) && video >= uint32(100*receiveTracks) &&
			receivedTracks[i][0].Load() == uint32(receiveTracks) && receivedTracks[i][1].Load() == uint32(receiveTracks) {
			served++
		}
		minAudio, minVideo = min(minAudio, audio), min(minVideo, video)
	}
	t.Logf("publishers=%d subscribers=%d tracksPerKind=%d served=%d minAudioPackets=%d minVideoPackets=%d",
		publisherCount, total, receiveTracks, served, minAudio, minVideo)
	if served != total {
		t.Fatalf("%d of %d participants received both media tracks", served, total)
	}
}
