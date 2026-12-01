package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// Run from the network (or an external host) whose media access is being tested.
func TestPublicMedia(t *testing.T) {
	link := os.Getenv("MEETING_PUBLIC_TEST_LINK")
	if link == "" {
		t.Skip("set MEETING_PUBLIC_TEST_LINK to the public meeting test URL")
	}
	site, err := url.Parse(link)
	if err != nil || site.Scheme != "https" || site.Host == "" {
		t.Fatal("a valid HTTPS test URL is required")
	}
	fragment, err := url.ParseQuery(site.Fragment)
	if err != nil || fragment.Get("key") == "" {
		t.Fatal("the public URL must include its test key")
	}
	origin := site.Scheme + "://" + site.Host
	client := &http.Client{Timeout: 12 * time.Second}
	post := func(path string, input, output any) error {
		body, err := json.Marshal(input)
		if err != nil {
			return err
		}
		req, err := http.NewRequest(http.MethodPost, origin+path, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		res, err := client.Do(req)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			return fmt.Errorf("%s returned HTTP %d", path, res.StatusCode)
		}
		return json.NewDecoder(res.Body).Decode(output)
	}
	type attendee struct{ Room, Token, ID, Mode string }
	enter := func(room any, name string) attendee {
		t.Helper()
		var entered attendee
		if err := post("/enter", map[string]any{"room": room, "name": name, "mode": "group", "key": fragment.Get("key")}, &entered); err != nil {
			t.Fatal(err)
		}
		if entered.Mode != "group" || entered.Token == "" {
			t.Fatal("public endpoint did not create a group meeting")
		}
		t.Cleanup(func() {
			var response struct{}
			_ = post("/leave", map[string]string{"token": entered.Token}, &response)
		})
		return entered
	}
	api, err := newAPI(webrtc.SettingEngine{})
	if err != nil {
		t.Fatal(err)
	}
	exchange := func(peer *webrtc.PeerConnection, user attendee, kind string, audio, video []string) {
		t.Helper()
		offer, err := peer.CreateOffer(nil)
		if err != nil {
			t.Fatal(err)
		}
		gathered := webrtc.GatheringCompletePromise(peer)
		if err := peer.SetLocalDescription(offer); err != nil {
			t.Fatal(err)
		}
		select {
		case <-gathered:
		case <-time.After(5 * time.Second):
		}
		var out answer
		if err := post("/media", map[string]any{"token": user.Token, "kind": kind, "offer": peer.LocalDescription(), "audio": audio, "video": video}, &out); err != nil {
			t.Fatal(err)
		}
		if err := peer.SetRemoteDescription(out.Answer); err != nil {
			t.Fatal(err)
		}
	}
	newPeer := func() *webrtc.PeerConnection {
		t.Helper()
		peer, err := api.NewPeerConnection(webrtc.Configuration{BundlePolicy: webrtc.BundlePolicyMaxBundle})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = peer.Close() })
		return peer
	}
	host := enter(nil, "公開測試發送端")
	guest := enter(host.Room, "公開測試接收端")
	sender, receiver := newPeer(), newPeer()
	var tracks []*webrtc.TrackLocalStaticRTP
	for _, codec := range []webrtc.RTPCodecCapability{opus, vp8} {
		track, err := webrtc.NewTrackLocalStaticRTP(codec, codec.MimeType, host.ID)
		if err != nil {
			t.Fatal(err)
		}
		tracks = append(tracks, track)
		transceiver, err := sender.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
		if err != nil {
			t.Fatal(err)
		}
		go drainFeedback(transceiver.Sender())
	}
	exchange(sender, host, "publish", nil, nil)
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
		if _, err := receiver.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
			t.Fatal(err)
		}
	}
	received := make(chan webrtc.RTPCodecType, 2)
	receiver.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		if _, _, err := track.ReadRTP(); err == nil {
			received <- track.Kind()
		}
	})
	exchange(receiver, guest, "subscribe", []string{host.ID}, []string{host.ID})
	t.Log("public HTTPS and both WebRTC answers succeeded")

	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.NewTimer(10 * time.Second)
	defer timeout.Stop()
	want := map[webrtc.RTPCodecType]bool{webrtc.RTPCodecTypeAudio: true, webrtc.RTPCodecTypeVideo: true}
	for sequence := uint16(1); len(want) > 0; {
		select {
		case kind := <-received:
			delete(want, kind)
		case <-ticker.C:
			for index, track := range tracks {
				_ = track.WriteRTP(&rtp.Packet{
					Header:  rtp.Header{Version: 2, SequenceNumber: sequence, Timestamp: uint32(sequence) * []uint32{960, 1800}[index]},
					Payload: []byte{0x10, 0x00, 0x00},
				})
			}
			sequence++
		case <-timeout.C:
			t.Fatalf("media not received: %v (sender=%s receiver=%s)", want, sender.ConnectionState(), receiver.ConnectionState())
		}
	}
	t.Log("received synthetic audio and video RTP through the public media service")
}
