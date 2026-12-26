// Barcode scanning with the phone camera. USB and Bluetooth scanners need nothing here:
// they type the code like a keyboard.
import { html, useEffect, useRef, useState, Sheet } from './ui.js';

export const canScan = () => 'BarcodeDetector' in window && Boolean(navigator.mediaDevices?.getUserMedia);

export function Scanner({ onCode, onClose }) {
  const video = useRef(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let stream;
    let timer;
    let active = true;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!active) return stream.getTracks().forEach((t) => t.stop());
        video.current.srcObject = stream;
        await video.current.play();
        const detector = new window.BarcodeDetector();
        const look = async () => {
          if (!active) return;
          const [found] = await detector.detect(video.current).catch(() => []);
          if (!active) return;
          if (found?.rawValue) return onCode(found.rawValue);
          timer = setTimeout(look, 200);
        };
        look();
      } catch {
        setProblem('The camera could not be opened. Allow camera access, or type the barcode.');
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return html`<${Sheet} title="Scan a barcode" onClose=${onClose}>
    ${problem ? html`<p class="banner">${problem}</p>` : html`<video class="scan" ref=${video} muted playsinline></video>
      <p class="muted center">Hold the barcode inside the picture.</p>`}
  <//>`;
}

// A hardware scanner types digits very fast and presses Enter. This catches that
// even when no text box is selected.
export function useKeyboardScanner(onCode) {
  const latest = useRef(onCode);
  latest.current = onCode;
  useEffect(() => {
    let typed = '';
    let last = 0;
    const key = (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.ctrlKey || e.metaKey) return;
      if (e.timeStamp - last > 100) typed = '';
      last = e.timeStamp;
      if (e.key === 'Enter' && typed.length >= 4) {
        e.preventDefault();
        latest.current(typed);
        typed = '';
      } else if (e.key.length === 1) typed += e.key;
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
}
