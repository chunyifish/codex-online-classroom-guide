"""Run with Python Playwright, Chrome and Node.js. No real devices or cloud credentials."""
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
MEDIA = """
const media = navigator.mediaDevices;
window.inputs = ['mic1', 'mic2', 'camera1', 'camera2'];
window.captures = [];
window.granted = false;
media.enumerateDevices = async () => inputs.map(id => ({
  kind: id.startsWith('mic') ? 'audioinput' : 'videoinput',
  deviceId: granted ? id : '', label: granted ? (window.labels?.[id] || id) : ''
}));
media.getUserMedia = async ({audio, video}) => {
  const id = (audio || video).deviceId?.exact || inputs.find(id => id.startsWith(audio ? 'mic' : 'camera'));
  if (!inputs.includes(id)) throw new DOMException('missing', 'NotFoundError');
  window.granted = true;
  const stream = audio ? new AudioContext().createMediaStreamDestination().stream
                       : document.createElement('canvas').captureStream();
  const track = stream.getTracks()[0];
  track.sourceId = id;
  track.getSettings = () => ({deviceId: id});
  captures.push(track);
  if (window.delayMic && audio) await new Promise(resolve => {window.releaseMic = resolve});
  return stream;
};
window.refreshInputs = () => media.dispatchEvent(new Event('devicechange'));
"""
# Keep the actual class entry and controls, replacing only the SFU client.
GROUP = """
export function groupMeeting() {
  return {
    close() {}, refreshGallery() {}, update() {},
    async devices(mic, camera) {
      if (window.rejectNext) {
        window.rejectNext = false;
        throw new Error('Simulated sync failure');
      }
      window.sent = {mic, camera};
    }
  };
}
"""


def check(page, url, password):
    page.set_default_timeout(5000)
    page.add_init_script(MEDIA)
    page.route('**/group.js', lambda route: route.fulfill(body=GROUP, content_type='text/javascript'))
    page.goto(url + '/ntputec/teacher')
    for key in ['mic', 'camera']:
        preview = page.locator(f'#preview-{key}-source')
        expect(preview).to_be_visible()
        if key == 'mic':
            expect(preview).to_contain_text('授權')
        page.click(f'#preview-{key}')
        expect(preview).to_contain_text(key + '2')
        preview.select_option(key + '2')
        expect(preview).to_be_enabled()
        assert page.evaluate("captures.at(-1).sourceId") == key + '2'
    page.reload()
    for key in ['mic', 'camera']:
        expect(page.locator(f'#preview-{key}-source')).to_have_value(key + '2')
    assert page.evaluate('captures.length') == 0
    page.fill('#lesson-title', 'Device check')
    page.fill('#fixed-teacher-code', password)
    page.fill('#name', 'Teacher')
    page.click('#enter')
    page.click('#light-tools')
    for key in ['mic', 'camera']:
        live = page.locator(f'#live-{key}-source')
        expect(live).to_be_visible()
        expect(live).to_have_value(key + '2')
        page.keyboard.press('Escape')
        page.click('#' + key)
        page.wait_for_function("key => window.sent?.[key]?.sourceId === key+'2'", arg=key)
        page.click('#light-tools')
        page.evaluate("key => {window.original = sent[key]; window.rejectNext = true}", key)
        live.select_option(key + '1')
        expect(live).to_have_value(key + '2')
        assert page.evaluate("original.readyState === 'live' && captures.at(-1).readyState === 'ended'")
        live.select_option(key + '1')
        page.wait_for_function("key => sent[key]?.sourceId === key+'1'", arg=key)
        assert page.evaluate("original.readyState === 'ended'")
        expect(page.locator(f'#preview-{key}-source')).to_have_value(key + '1')
        page.evaluate("key => {inputs.push(key+'3'); refreshInputs()}", key)
        expect(live).to_contain_text(key + '3')
        page.evaluate("key => {inputs.pop(); refreshInputs()}", key)
        expect(live).not_to_contain_text(key + '3')
    # A browser may omit devicechange. Returning to the tab must still refresh the list.
    page.evaluate("inputs = ['mic2','camera2']; window.dispatchEvent(new Event('focus'))")
    expect(page.locator('#live-mic-source')).to_contain_text('已記住')
    page.keyboard.press('Escape')
    page.evaluate("sent.mic.stop(); sent.mic.dispatchEvent(new Event('ended'))")
    page.wait_for_function("sent.mic === null")
    page.click('#mic')
    page.wait_for_function("sent.mic?.sourceId === 'mic2' && !localStorage.getItem('classroom-mic-device-id')")
    expect(page.locator('#live-mic-source')).to_have_value('')
    assert page.evaluate("sent.camera.sourceId === 'camera1'")
    # Prefer a physical microphone array over USB, and handle either event order.
    page.evaluate("""() => {
      window.labels = {mic3:'USB Microphone Array', mic4:'麥克風陣列 (Realtek Audio)'};
      inputs = ['mic3','mic4','camera1'];
      window.before = captures.length;
      refreshInputs();
      sent.mic.stop();
      sent.mic.dispatchEvent(new Event('ended'));
    }""")
    page.wait_for_function("sent.mic?.sourceId === 'mic4'")
    expect(page.locator('#status-text')).to_contain_text('已自動切換至內建麥克風')
    expect(page.locator('#live-mic-source')).to_have_value('mic4')
    assert page.evaluate("captures.length === before+1 && sent.camera.sourceId === 'camera1'")
    page.click('#light-tools')
    page.locator('#live-mic-source').select_option('mic3')
    page.keyboard.press('Escape')
    page.wait_for_function("sent.mic?.sourceId === 'mic3'")
    page.evaluate("inputs = ['mic4','camera1']; refreshInputs()")
    page.wait_for_function("sent.mic?.sourceId === 'mic4'")
    assert page.evaluate("localStorage.getItem('classroom-mic-device-id') === 'mic3'")
    page.evaluate("inputs.push('mic3'); refreshInputs()")
    page.click('#light-tools')
    page.locator('#live-mic-source').select_option('mic3')
    page.keyboard.press('Escape')
    page.wait_for_function("sent.mic?.sourceId === 'mic3'")
    page.evaluate("window.delayMic = true; inputs = ['mic4','camera1']; refreshInputs()")
    page.wait_for_function("!!window.releaseMic")
    page.click('#mic')
    page.evaluate("releaseMic()")
    page.wait_for_function("sent.mic === null && captures.at(-1).readyState === 'ended'")
    expect(page.locator('#mic')).to_have_attribute('aria-pressed', 'false')
    page.evaluate("window.delayMic = false; inputs.push('mic3'); refreshInputs()")
    page.click('#mic')
    page.wait_for_function("sent.mic?.sourceId === 'mic3'")
    page.evaluate("""() => {
      window.rejectNext = true;
      inputs = ['mic4','camera1'];
      sent.mic.stop();
      sent.mic.dispatchEvent(new Event('ended'));
    }""")
    page.wait_for_function("sent.mic === null && captures.at(-1).readyState === 'ended'")
    expect(page.locator('#status-text')).to_contain_text('無法自動切換')
    assert page.evaluate("sent.camera.sourceId === 'camera1'")
    student = page.context.browser.new_page(viewport={'width': 390, 'height': 844})
    student.set_default_timeout(5000)
    student.add_init_script(MEDIA)
    student.route('**/group.js', lambda route: route.fulfill(body=GROUP, content_type='text/javascript'))
    student.goto(url + '/ntputec')
    student.fill('#name', 'Student')
    student.click('#enter')
    student.click('#camera')
    student.click('#light-tools')
    student.locator('#live-camera-source').select_option('camera2')
    student.wait_for_function("window.sent?.camera?.sourceId === 'camera2'")
    student.keyboard.press('Escape')
    student.click('#mic')
    student.wait_for_function("sent.mic?.sourceId === 'mic1'")
    student.evaluate("""() => {
      window.labels = {mic2:'Internal Microphone'};
      inputs = ['mic2','camera2'];
      sent.mic.stop();
      sent.mic.dispatchEvent(new Event('ended'));
      refreshInputs();
    }""")
    student.wait_for_function("sent.mic === null")
    assert student.evaluate("!captures.some(t => t.sourceId === 'mic2')")
    student.close()


if __name__ == '__main__':
    assert (ROOT / 'public/app.js').read_bytes() == (ROOT / 'cloud/public/app.js').read_bytes()
    with tempfile.TemporaryDirectory() as archive, sync_playwright() as pw:
        password = secrets.token_hex(16)
        env = dict(os.environ, MEETING_HOST='127.0.0.1', MEETING_PORT='0',
                   MEETING_CHAT_DIRECTORY=archive, MEETING_FIXED_TEACHER_CODE=password,
                   MEETING_SFU_URL='http://127.0.0.1:1', MEETING_SFU_KEY=secrets.token_hex(32))
        server = subprocess.Popen(['node', 'server.mjs'], cwd=ROOT, env=env, stdout=subprocess.PIPE)
        try:
            url = 'http://' + server.stdout.readline().decode().strip().split('http://')[1]
            browser = pw.chromium.launch(channel='chrome', headless=True)
            check(browser.new_page(), url, password)
            browser.close()
            print('Device source checks passed')
        finally:
            server.terminate()
            server.wait()
