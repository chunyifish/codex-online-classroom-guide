import { download } from './download.js';

export function lessonRecording({ title, status, button, indicator, compact = false, mp4Only = false }) {
  let current;

  function updateButton(recording) {
    const label = recording ? '停止錄影並下載' : '開始本機錄影';
    button.textContent = compact ? (recording ? '停止錄影' : '錄影') : label;
    if (compact) button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(recording));
    indicator.hidden = !recording;
  }

  if (compact) updateButton(false);

  function updateInputs(video, mic) {
    if (!current || current.recorder.state !== 'recording') return;
    if (current.video !== video || video.readyState !== 'live') {
      status('錄影來源已變更，正在下載這段錄影。');
      stop();
      return;
    }
    if (current.mic === mic) return;
    current.source?.disconnect();
    current.mic = mic;
    current.source = mic ? current.context.createMediaStreamSource(new MediaStream([mic])) : null;
    current.source?.connect(current.audio);
  }

  function stop() {
    if (current?.recorder.state === 'recording') {
      button.disabled = true;
      current.recorder.stop();
    }
  }

  function start(video, mic) {
    if (current) return;
    if (!video || video.readyState !== 'live') throw new Error('請先分享畫面或開啟相機，再開始錄影。');
    if (!window.MediaRecorder || !window.AudioContext) throw new Error('請使用支援錄影的桌面瀏覽器。');
    const formats = mp4Only ? ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4']
      : ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    const mimeType = formats.find(type => MediaRecorder.isTypeSupported(type));
    if (mp4Only && !mimeType) throw new Error('此瀏覽器無法直接錄製 MP4，請使用最新版桌面 Chrome 或 Edge。');
    const context = new AudioContext();
    const audio = context.createMediaStreamDestination();
    const chunks = [];
    const videoCopy = video.clone();
    const stream = new MediaStream([videoCopy, ...audio.stream.getAudioTracks()]);
    let recordingError;
    try {
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      current = { context, audio, recorder, video };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { recordingError = '錄影中斷。'; };
      recorder.onstop = () => {
        current = null;
        stream.getTracks().forEach(track => track.stop());
        void context.close().catch(() => {});
        button.disabled = false;
        updateButton(false);
        if (!chunks.length) {
          status(recordingError || '錄影尚未產生內容，請重新錄製。');
          return;
        }
        const type = chunks[0].type || recorder.mimeType || mimeType || '';
        download(new Blob(chunks, { type }), title, type.includes('mp4') ? '錄影.mp4' : '錄影.webm');
        status(recordingError ? '錄影中斷，已開始下載可用的片段。' : '已開始下載課堂錄影。');
      };
      if (recorder.mimeType.startsWith('video/mp4') || mimeType?.startsWith('video/mp4')) {
        // A timeslice switches Chromium to live MP4 output without the seek index.
        recorder.start();
      } else {
        recorder.start(1000);
      }
      updateInputs(video, mic);
      void context.resume().catch(() => status('無法錄製麥克風聲音，請檢查瀏覽器的音訊設定。'));
    } catch (error) {
      if (current?.recorder.state === 'recording') stop();
      else {
        current = null;
        stream.getTracks().forEach(track => track.stop());
        void context.close().catch(() => {});
      }
      throw error;
    }
    updateButton(true);
  }

  return { toggle: (video, mic) => current ? stop() : start(video, mic), stop, updateInputs,
    active: () => Boolean(current) };
}
