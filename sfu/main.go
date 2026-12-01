package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

const (
	maxParticipants = 200
	maxAudioTracks  = 6
	maxVideoTracks  = 6
	audioLevelURI   = "urn:ietf:params:rtp-hdrext:ssrc-audio-level"
)

var opus = webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2, SDPFmtpLine: "minptime=10;useinbandfec=1"}
var vp8 = webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000, RTCPFeedback: []webrtc.RTCPFeedback{
	{Type: "nack"}, {Type: "nack", Parameter: "pli"},
}}

type publication struct {
	audio    *webrtc.TrackLocalStaticRTP
	video    *webrtc.TrackLocalStaticRTP
	speaking atomic.Int64
	muted    atomic.Bool
	sourceMu sync.Mutex
	source   *webrtc.PeerConnection
	ssrc     uint32
	lastPLI  time.Time
}

type participant struct {
	upload, download *webrtc.PeerConnection
	tracks           *publication
	publishing       bool
	subscribing      bool
}

type mediaRoom map[string]*participant

type service struct {
	mu    sync.Mutex
	rooms map[string]mediaRoom
	api   *webrtc.API
	key   string
}

type request struct {
	Room, Peer, Kind string
	Offer            webrtc.SessionDescription
	Audio, Video     []string
	Muted            bool
}

type answer struct {
	Answer webrtc.SessionDescription `json:"answer"`
	Audio  []string                  `json:"audio"`
	Video  []string                  `json:"video"`
}

func newAPI(settings webrtc.SettingEngine) (*webrtc.API, error) {
	var media webrtc.MediaEngine
	if err := media.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: opus, PayloadType: 111}, webrtc.RTPCodecTypeAudio); err != nil {
		return nil, err
	}
	if err := media.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: vp8, PayloadType: 96}, webrtc.RTPCodecTypeVideo); err != nil {
		return nil, err
	}
	if err := media.RegisterHeaderExtension(webrtc.RTPHeaderExtensionCapability{URI: audioLevelURI}, webrtc.RTPCodecTypeAudio); err != nil {
		return nil, err
	}
	registry := &interceptor.Registry{}
	if err := webrtc.RegisterDefaultInterceptors(&media, registry); err != nil {
		return nil, err
	}
	return webrtc.NewAPI(webrtc.WithMediaEngine(&media), webrtc.WithInterceptorRegistry(registry), webrtc.WithSettingEngine(settings)), nil
}

func (s *service) reserve(in request) (*participant, *publication, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	room := s.rooms[in.Room]
	if room == nil {
		room = make(mediaRoom)
		s.rooms[in.Room] = room
	}
	peer := room[in.Peer]
	if peer == nil {
		if len(room) >= maxParticipants {
			return nil, nil, errors.New("room full")
		}
		peer = &participant{}
		room[in.Peer] = peer
	}
	if in.Kind == "subscribe" {
		if peer.subscribing {
			return nil, nil, errors.New("subscription already negotiating")
		}
		peer.subscribing = true
		return peer, nil, nil
	}
	if peer.publishing || peer.upload != nil {
		return nil, nil, errors.New("publication already open")
	}
	audio, err := webrtc.NewTrackLocalStaticRTP(opus, in.Peer+"-audio", in.Peer)
	if err != nil {
		return nil, nil, err
	}
	video, err := webrtc.NewTrackLocalStaticRTP(vp8, in.Peer+"-video", in.Peer)
	if err != nil {
		return nil, nil, err
	}
	peer.publishing = true
	return peer, &publication{audio: audio, video: video}, nil
}

func (s *service) finish(in request, peer *participant, tracks *publication, pc *webrtc.PeerConnection, keep bool) bool {
	s.mu.Lock()
	room := s.rooms[in.Room]
	if room[in.Peer] != peer {
		s.mu.Unlock()
		return false
	}
	var previous *webrtc.PeerConnection
	if in.Kind == "publish" {
		peer.publishing = false
		if keep {
			peer.upload, peer.tracks = pc, tracks
		}
	} else {
		peer.subscribing = false
		if keep {
			previous, peer.download = peer.download, pc
		}
	}
	if !keep && peer.upload == nil && peer.download == nil && !peer.publishing && !peer.subscribing {
		delete(room, in.Peer)
		if len(room) == 0 {
			delete(s.rooms, in.Room)
		}
	}
	s.mu.Unlock()
	if previous != nil {
		_ = previous.Close()
	}
	return true
}

func (s *service) remove(roomID, peerID string, only *webrtc.PeerConnection) {
	s.mu.Lock()
	room := s.rooms[roomID]
	peer := room[peerID]
	if peer == nil {
		s.mu.Unlock()
		return
	}
	var upload, download *webrtc.PeerConnection
	if only == nil || peer.upload == only {
		upload, peer.upload, peer.tracks = peer.upload, nil, nil
	}
	if only == nil || peer.download == only {
		download, peer.download = peer.download, nil
	}
	if only == nil || (peer.upload == nil && peer.download == nil && !peer.publishing && !peer.subscribing) {
		delete(room, peerID)
		if len(room) == 0 {
			delete(s.rooms, roomID)
		}
	}
	s.mu.Unlock()
	for _, pc := range []*webrtc.PeerConnection{upload, download} {
		if pc != nil {
			_ = pc.Close()
		}
	}
}

func (s *service) subscribe(pc *webrtc.PeerConnection, in request, result *answer) ([]*publication, error) {
	s.mu.Lock()
	room := s.rooms[in.Room]
	published := make(map[string]*publication, len(room))
	for id, peer := range room {
		published[id] = peer.tracks
	}
	s.mu.Unlock()
	var videoSources []*publication
	for _, target := range []struct {
		ids   []string
		taken *[]string
		video bool
	}{
		{in.Audio, &result.Audio, false},
		{in.Video, &result.Video, true},
	} {
		for _, id := range target.ids {
			tracks := published[id]
			if id == in.Peer || tracks == nil {
				continue
			}
			track := tracks.audio
			if target.video {
				track = tracks.video
			}
			transceiver, err := pc.AddTransceiverFromTrack(track, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly})
			if err != nil {
				return nil, err
			}
			if target.video {
				videoSources = append(videoSources, tracks)
				go forwardFeedback(transceiver.Sender(), tracks)
			} else {
				go drainFeedback(transceiver.Sender())
			}
			*target.taken = append(*target.taken, id)
		}
	}
	return videoSources, nil
}

func drainFeedback(sender *webrtc.RTPSender) {
	for {
		if _, _, err := sender.ReadRTCP(); err != nil {
			return
		}
	}
}

func forwardFeedback(sender *webrtc.RTPSender, tracks *publication) {
	for {
		packets, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		for _, packet := range packets {
			switch packet.(type) {
			case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
				tracks.requestKeyframe()
			}
		}
	}
}

func (tracks *publication) requestKeyframe() {
	tracks.sourceMu.Lock()
	source, ssrc := tracks.source, tracks.ssrc
	if source == nil || time.Since(tracks.lastPLI) < 400*time.Millisecond {
		tracks.sourceMu.Unlock()
		return
	}
	tracks.lastPLI = time.Now()
	tracks.sourceMu.Unlock()
	_ = source.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: ssrc}})
}

func forward(pc *webrtc.PeerConnection, remote *webrtc.TrackRemote, receiver *webrtc.RTPReceiver, tracks *publication) {
	target := tracks.audio
	levelID := 0
	if remote.Kind() == webrtc.RTPCodecTypeVideo {
		target = tracks.video
		tracks.sourceMu.Lock()
		tracks.source, tracks.ssrc = pc, uint32(remote.SSRC())
		tracks.sourceMu.Unlock()
	} else {
		for _, extension := range receiver.GetParameters().HeaderExtensions {
			if extension.URI == audioLevelURI {
				levelID = extension.ID
				break
			}
		}
	}
	for {
		packet, _, err := remote.ReadRTP()
		if err != nil {
			return
		}
		if remote.Kind() == webrtc.RTPCodecTypeAudio && tracks.muted.Load() {
			continue
		}
		if levelID > 0 && levelID <= 255 {
			level := packet.GetExtension(uint8(levelID))
			if len(level) == 1 && level[0]&0x7f < 60 {
				tracks.speaking.Store(time.Now().UnixMilli())
			}
		}
		// RTP extensions, such as transport sequence numbers, are hop-local.
		packet.Header.Extension = false
		packet.Header.Extensions = nil
		_ = target.WriteRTP(packet)
	}
}

func (s *service) negotiate(ctx context.Context, in request) (answer, error) {
	result := answer{Audio: []string{}, Video: []string{}}
	peer, tracks, err := s.reserve(in)
	if err != nil {
		return result, err
	}
	var pc *webrtc.PeerConnection
	keep := false
	defer func() {
		if !keep {
			s.finish(in, peer, tracks, pc, false)
			if pc != nil {
				_ = pc.Close()
			}
		}
	}()
	pc, err = s.api.NewPeerConnection(webrtc.Configuration{BundlePolicy: webrtc.BundlePolicyMaxBundle})
	if err != nil {
		return result, err
	}
	var videoSources []*publication
	if in.Kind == "publish" {
		pc.OnTrack(func(remote *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
			forward(pc, remote, receiver, tracks)
		})
	} else {
		videoSources, err = s.subscribe(pc, in, &result)
		if err != nil {
			return result, err
		}
	}
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			for _, source := range videoSources {
				source.requestKeyframe()
			}
		} else if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			s.remove(in.Room, in.Peer, pc)
		}
	})
	if err = pc.SetRemoteDescription(in.Offer); err != nil {
		return result, err
	}
	local, err := pc.CreateAnswer(nil)
	if err != nil {
		return result, err
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err = pc.SetLocalDescription(local); err != nil {
		return result, err
	}
	select {
	case <-gathered:
	case <-ctx.Done():
		return result, ctx.Err()
	}
	if !s.finish(in, peer, tracks, pc, true) {
		return result, errors.New("participant left during setup")
	}
	keep = true
	result.Answer = *pc.LocalDescription()
	return result, nil
}

func (s *service) activity() map[string][]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := make(map[string][]string, len(s.rooms))
	for id, room := range s.rooms {
		active := make([]string, 0)
		for participantID, peer := range room {
			if peer.tracks != nil && time.Since(time.UnixMilli(peer.tracks.speaking.Load())) < 1500*time.Millisecond {
				active = append(active, participantID)
			}
		}
		sort.Strings(active)
		result[id] = active
	}
	return result
}

func (s *service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.key)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if r.Method == http.MethodGet && r.URL.Path == "/activity" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s.activity())
		return
	}
	if r.Method != http.MethodPost || (r.URL.Path != "/answer" && r.URL.Path != "/leave" &&
		r.URL.Path != "/mute" && r.URL.Path != "/unsubscribe") {
		http.NotFound(w, r)
		return
	}
	var in request
	r.Body = http.MaxBytesReader(w, r.Body, 65536)
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Room == "" || in.Peer == "" {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if r.URL.Path == "/leave" {
		s.remove(in.Room, in.Peer, nil)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.URL.Path == "/mute" || r.URL.Path == "/unsubscribe" {
		s.mu.Lock()
		var download *webrtc.PeerConnection
		peer := s.rooms[in.Room][in.Peer]
		if peer != nil {
			if r.URL.Path == "/mute" && peer.tracks != nil {
				peer.tracks.muted.Store(in.Muted)
				peer.tracks.speaking.Store(0)
			}
			if r.URL.Path == "/unsubscribe" {
				download = peer.download
			}
		}
		s.mu.Unlock()
		if download != nil {
			s.remove(in.Room, in.Peer, download)
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if (in.Kind != "publish" && in.Kind != "subscribe") || in.Offer.Type != webrtc.SDPTypeOffer ||
		len(in.Audio) > maxAudioTracks || len(in.Video) > maxVideoTracks {
		http.Error(w, "invalid offer", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	out, err := s.negotiate(ctx, in)
	if err != nil {
		log.Printf("negotiation failed (%s): %v", in.Kind, err)
		http.Error(w, "media negotiation failed", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(out); err != nil && !errors.Is(err, io.ErrClosedPipe) {
		log.Printf("write answer: %v", err)
	}
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func openMediaSocket(address string) (*net.UDPConn, error) {
	addr, err := net.ResolveUDPAddr("udp4", address)
	if err != nil {
		return nil, err
	}
	socket, err := net.ListenUDP("udp4", addr)
	if err != nil {
		return nil, err
	}
	for _, setBuffer := range []func(int) error{socket.SetReadBuffer, socket.SetWriteBuffer} {
		if err := setBuffer(4 * 1024 * 1024); err != nil {
			log.Printf("could not enlarge UDP buffer: %v", err)
		}
	}
	return socket, nil
}

func main() {
	key := os.Getenv("MEETING_SFU_KEY")
	if len(key) < 32 {
		log.Fatal("MEETING_SFU_KEY must contain at least 32 characters")
	}
	udp, err := openMediaSocket(envOr("MEETING_SFU_UDP", "127.0.0.1:8444"))
	if err != nil {
		log.Fatal(err)
	}
	defer udp.Close()
	var settings webrtc.SettingEngine
	settings.SetICEUDPMux(webrtc.NewICEUDPMux(nil, udp))
	settings.SetIncludeLoopbackCandidate(true)
	if publicIP := os.Getenv("MEETING_SFU_PUBLIC_IP"); publicIP != "" {
		if net.ParseIP(publicIP).To4() == nil {
			log.Fatal("MEETING_SFU_PUBLIC_IP must be IPv4")
		}
		settings.SetNAT1To1IPs([]string{publicIP}, webrtc.ICECandidateTypeHost)
	}
	api, err := newAPI(settings)
	if err != nil {
		log.Fatal(err)
	}
	addr := envOr("MEETING_SFU_HTTP", "127.0.0.1:8789")
	log.Printf("media signaling %s; UDP %s", addr, udp.LocalAddr())
	server := &http.Server{Addr: addr, Handler: &service{rooms: make(map[string]mediaRoom), api: api, key: key},
		ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 12 * time.Second}
	log.Fatal(server.ListenAndServe())
}
