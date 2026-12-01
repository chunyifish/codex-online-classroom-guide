package main

import (
	"context"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func TestMediaFanout(t *testing.T) {
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	api, err := newAPI(settings)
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
	backend := &service{rooms: make(map[string]mediaRoom), api: serverAPI}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	newClient := func() *webrtc.PeerConnection {
		t.Helper()
		pc, err := api.NewPeerConnection(webrtc.Configuration{BundlePolicy: webrtc.BundlePolicyMaxBundle})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pc.Close() })
		return pc
	}
	exchange := func(pc *webrtc.PeerConnection, in request) answer {
		t.Helper()
		offer, err := pc.CreateOffer(nil)
		if err != nil {
			t.Fatal(err)
		}
		gathered := webrtc.GatheringCompletePromise(pc)
		if err := pc.SetLocalDescription(offer); err != nil {
			t.Fatal(err)
		}
		select {
		case <-gathered:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		in.Room = "room"
		in.Offer = *pc.LocalDescription()
		t.Cleanup(func() { backend.remove(in.Room, in.Peer, nil) })
		out, err := backend.negotiate(ctx, in)
		if err != nil {
			t.Fatalf("%s %s: %v", in.Kind, in.Peer, err)
		}
		if err := pc.SetRemoteDescription(out.Answer); err != nil {
			t.Fatal(err)
		}
		return out
	}
	capture := make(map[string][]*webrtc.TrackLocalStaticRTP)
	for _, peer := range []string{"speaker-a", "speaker-b"} {
		pc := newClient()
		for _, codec := range []webrtc.RTPCodecCapability{opus, vp8} {
			track, err := webrtc.NewTrackLocalStaticRTP(codec, codec.MimeType, peer)
			if err != nil {
				t.Fatal(err)
			}
			transceiver, err := pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
			if err != nil {
				t.Fatal(err)
			}
			go drainFeedback(transceiver.Sender())
			capture[peer] = append(capture[peer], track)
		}
		exchange(pc, request{Peer: peer, Kind: "publish"})
	}

	received := make(chan string, 8)
	listen := func(peer string, audio, video []string) {
		pc := newClient()
		for _, group := range []struct {
			count int
			kind  webrtc.RTPCodecType
		}{{len(audio), webrtc.RTPCodecTypeAudio}, {len(video), webrtc.RTPCodecTypeVideo}} {
			for range group.count {
				if _, err := pc.AddTransceiverFromKind(group.kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
					t.Fatal(err)
				}
			}
		}
		pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
			if packet, _, err := track.ReadRTP(); err == nil && len(packet.Payload) > 0 {
				received <- peer + "/" + track.StreamID() + "/" + track.Kind().String()
			}
		})
		out := exchange(pc, request{Peer: peer, Kind: "subscribe", Audio: audio, Video: video})
		if len(out.Audio) != len(audio) || len(out.Video) != len(video) {
			t.Fatalf("missing subscription: answer selected audio=%v video=%v", out.Audio, out.Video)
		}
	}
	listen("viewer", []string{"speaker-a", "speaker-b"}, []string{"speaker-b"})
	listen("speaker-a", []string{"speaker-b"}, []string{"speaker-b"})

	var sequence atomic.Uint32
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	want := map[string]bool{
		"viewer/speaker-a/audio":    true,
		"viewer/speaker-b/audio":    true,
		"viewer/speaker-b/video":    true,
		"speaker-a/speaker-b/audio": true,
		"speaker-a/speaker-b/video": true,
	}
	for len(want) > 0 {
		select {
		case <-ctx.Done():
			t.Fatalf("missing forwarded RTP: %v", want)
		case event := <-received:
			if !want[event] {
				t.Fatalf("unexpected subscription %s", event)
			}
			delete(want, event)
		case <-tick.C:
			n := sequence.Add(1)
			for _, tracks := range capture {
				for index, track := range tracks {
					step := uint32(960)
					if index == 1 {
						step = 1800
					}
					_ = track.WriteRTP(&rtp.Packet{
						Header:  rtp.Header{Version: 2, SequenceNumber: uint16(n), Timestamp: n * step, Marker: true},
						Payload: []byte{0xf8, 0xff, 0xfe},
					})
				}
			}
		}
	}
}
