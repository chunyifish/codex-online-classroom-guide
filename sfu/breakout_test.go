package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// TestBreakoutCapacity exercises the classroom API and the attached SFU together.
func TestBreakoutCapacity(t *testing.T) {
	link := os.Getenv("MEETING_BREAKOUT_TEST_LINK")
	if link == "" {
		t.Skip("set MEETING_BREAKOUT_TEST_LINK to a disposable classroom service")
	}
	site, err := url.Parse(link)
	if err != nil || site.Host == "" || (site.Scheme != "https" && site.Scheme != "http") {
		t.Fatal("a classroom HTTP or HTTPS URL is required")
	}
	params, err := url.ParseQuery(site.Fragment)
	if err != nil {
		t.Fatal(err)
	}
	origin := site.Scheme + "://" + site.Host
	client := &http.Client{Timeout: 15 * time.Second}
	post := func(path string, fields any, expected int, result any) {
		t.Helper()
		body, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, origin+path, bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != expected {
			t.Fatalf("%s returned %d; expected %d", path, res.StatusCode, expected)
		}
		if result != nil {
			if err := json.NewDecoder(res.Body).Decode(result); err != nil {
				t.Fatal(err)
			}
		}
	}
	type roomState struct {
		Type, MediaId string
		MediaEpoch    int
		Group         int
		Round         *struct{ ID string }
	}
	type attendee struct {
		Room, Token, Resume string
		Classroom           struct{ Breakout roomState }
	}
	enter := func(room any, name, resume string) attendee {
		t.Helper()
		var out attendee
		post("/enter", map[string]any{
			"room": room, "name": name, "resume": resume, "key": params.Get("key"),
			"mode": "classroom", "title": "30 人分組容量測試",
		}, http.StatusOK, &out)
		return out
	}
	watch := func(user attendee, updates chan<- roomState) context.CancelFunc {
		ctx, cancel := context.WithCancel(context.Background())
		t.Cleanup(cancel)
		body, _ := json.Marshal(map[string]any{"token": user.Token})
		go func() {
			for ctx.Err() == nil {
				req, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+"/events", bytes.NewReader(body))
				if err != nil {
					return
				}
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Origin", origin)
				res, err := client.Do(req)
				if err != nil {
					continue
				}
				var out struct{ Events []roomState }
				err = json.NewDecoder(res.Body).Decode(&out)
				res.Body.Close()
				if res.StatusCode == http.StatusNotFound {
					return
				}
				if err != nil || res.StatusCode != http.StatusOK {
					time.Sleep(150 * time.Millisecond)
					continue
				}
				if updates == nil {
					continue
				}
				for _, state := range out.Events {
					if state.Type == "breakout" {
						select {
						case updates <- state:
						case <-ctx.Done():
							return
						}
					}
				}
			}
		}()
		return cancel
	}
	poll := func(updates <-chan roomState, match func(roomState) bool) roomState {
		t.Helper()
		deadline := time.NewTimer(30 * time.Second)
		defer deadline.Stop()
		for {
			select {
			case state := <-updates:
				if match(state) {
					return state
				}
			case <-deadline.C:
				t.Fatal("did not receive expected breakout event")
			}
		}
	}
	teacher := enter(nil, "測試教師", "")
	watch(teacher, nil)
	defer post("/class-end", map[string]any{"token": teacher.Token}, http.StatusOK, nil)
	students := make([]attendee, 30)
	updates := make([]chan roomState, len(students))
	var stopFirst context.CancelFunc
	for i := range students {
		students[i] = enter(teacher.Room, fmt.Sprintf("學生 %02d", i+1), "")
		updates[i] = make(chan roomState, 12)
		stop := watch(students[i], updates[i])
		if i == 0 {
			stopFirst = stop
		}
	}
	post("/class-breakout", map[string]any{"token": students[0].Token, "action": "start"}, http.StatusForbidden, nil)
	start := func() ([]roomState, []int) {
		post("/class-breakout", map[string]any{
			"token": teacher.Token, "action": "start", "count": 6, "minutes": 5,
			"text": "分組討論題目", "assignments": [][]any{},
		}, http.StatusOK, nil)
		states := make([]roomState, len(students))
		counts := make([]int, 6)
		for i := range students {
			states[i] = poll(updates[i], func(state roomState) bool { return state.Round != nil && state.Group >= 1 && state.Group <= 6 })
			counts[states[i].Group-1]++
		}
		for group, count := range counts {
			if count != 5 {
				t.Fatalf("group %d has %d students; want 5", group+1, count)
			}
		}
		return states, counts
	}
	states, counts := start()
	t.Logf("30 students assigned; group counts %v", counts)
	stopFirst()
	resumed := enter(teacher.Room, "重新整理", students[0].Resume)
	if resumed.Classroom.Breakout.Group != states[0].Group || resumed.Classroom.Breakout.Round.ID != states[0].Round.ID {
		t.Fatal("resuming changed the original group")
	}
	students[0], states[0] = resumed, resumed.Classroom.Breakout
	updates[0] = make(chan roomState, 12)
	watch(resumed, updates[0])

	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	api, err := newAPI(settings)
	if err != nil {
		t.Fatal(err)
	}
	peers := make([]*webrtc.PeerConnection, 0, len(students)*2)
	defer func() {
		for _, peer := range peers {
			_ = peer.Close()
		}
	}()
	newPeer := func() *webrtc.PeerConnection {
		t.Helper()
		pc, err := api.NewPeerConnection(webrtc.Configuration{BundlePolicy: webrtc.BundlePolicyMaxBundle})
		if err != nil {
			t.Fatal(err)
		}
		peers = append(peers, pc)
		return pc
	}
	exchange := func(index int, pc *webrtc.PeerConnection, kind string, sources []string) answer {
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
		case <-time.After(4 * time.Second):
		}
		var out answer
		post("/media", map[string]any{
			"token": students[index].Token, "mediaEpoch": states[index].MediaEpoch, "kind": kind,
			"offer": pc.LocalDescription(), "audio": sources, "video": sources,
		}, http.StatusOK, &out)
		if err := pc.SetRemoteDescription(out.Answer); err != nil {
			t.Fatal(err)
		}
		return out
	}
	published := make([][2]*webrtc.TrackLocalStaticRTP, len(students))
	for i := range students {
		pc := newPeer()
		for j, codec := range []webrtc.RTPCodecCapability{opus, vp8} {
			track, err := webrtc.NewTrackLocalStaticRTP(codec, fmt.Sprint(j), states[i].MediaId)
			if err != nil {
				t.Fatal(err)
			}
			transceiver, err := pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
			if err != nil {
				t.Fatal(err)
			}
			go drainFeedback(transceiver.Sender())
			published[i][j] = track
		}
		exchange(i, pc, "publish", nil)
	}
	received := make([][2]atomic.Uint32, len(students))
	for i := range students {
		pc := newPeer()
		for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
			for range 5 {
				if _, err := pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
					t.Fatal(err)
				}
			}
		}
		allowed := make(map[string]bool)
		sources := make([]string, 0, 5)
		for j, state := range states {
			if j != i && state.Group == states[i].Group {
				allowed[state.MediaId] = true
				sources = append(sources, state.MediaId)
			}
		}
		for _, state := range states {
			if state.Group != states[i].Group {
				sources = append(sources, state.MediaId)
				break
			}
		}
		out := exchange(i, pc, "subscribe", sources)
		for _, selected := range [][]string{out.Audio, out.Video} {
			if len(selected) != 4 {
				t.Fatalf("student %d received %d subscriptions; want 4", i, len(selected))
			}
			for _, source := range selected {
				if !allowed[source] {
					t.Fatalf("student %d was subscribed to a different group", i)
				}
			}
		}
		pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
			if _, _, err := track.ReadRTP(); err != nil || !allowed[track.StreamID()] {
				return
			}
			kind := 0
			if track.Kind() == webrtc.RTPCodecTypeVideo {
				kind = 1
			}
			received[i][kind].Add(1)
			for {
				if _, _, err := track.ReadRTP(); err != nil {
					return
				}
			}
		})
	}
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	payloads := [2][]byte{make([]byte, 80), make([]byte, 900)}
	for sequence := 1; sequence <= 250; sequence++ {
		<-ticker.C
		for _, tracks := range published {
			for kind, track := range tracks {
				_ = track.WriteRTP(&rtp.Packet{
					Header: rtp.Header{Version: 2, SequenceNumber: uint16(sequence),
						Timestamp: uint32(sequence * [2]int{960, 1800}[kind]), Marker: true},
					Payload: payloads[kind],
				})
			}
		}
	}
	for i := range received {
		if audio, video := received[i][0].Load(), received[i][1].Load(); audio != 4 || video != 4 {
			t.Fatalf("student %d received %d audio and %d video tracks; want 4 each", i, audio, video)
		}
	}
	t.Log("all 30 students received all four in-group audio and video tracks concurrently")
	finish := func(roundID string) {
		post("/class-breakout", map[string]any{"token": teacher.Token, "action": "finish", "round": roundID}, http.StatusOK, nil)
		for _, updates := range updates {
			poll(updates, func(state roomState) bool { return state.Round == nil && state.Group == 0 })
		}
	}
	finish(states[0].Round.ID)
	post("/media-state", map[string]any{"token": students[0].Token, "mediaEpoch": states[0].MediaEpoch}, http.StatusConflict, nil)
	next, _ := start()
	different := false
	for i, state := range states {
		different = different || state.Group != next[i].Group
	}
	if !different {
		t.Fatal("the second random round reproduced every original assignment")
	}
	finish(next[0].Round.ID)
	t.Log("all 30 students returned twice; refresh kept the original group and a new round reshuffled")
}
