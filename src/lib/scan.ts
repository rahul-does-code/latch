import jsQR from "jsqr";

/** Longest side of the frame handed to the decoder. Larger is slower and reads no better. */
const SIZE = 800;

/**
 * Shows the back camera in `video` and reports each QR code it reads until the returned function is called.
 * Rejects if the camera cannot be opened.
 */
export async function startScanner(video: HTMLVideoElement, onText: (text: string) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: "environment", width: { ideal: 1280 } },
  });
  let timer = 0;
  let stopped = false;
  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
  };
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  try {
    if (!context) throw new Error("Canvas unavailable");
    video.srcObject = stream;
    await video.play();
  } catch (error) {
    stop();
    throw error;
  }
  const read = () => {
    if (stopped) return;
    // The centre square, which is what the preview shows.
    const side = Math.min(video.videoWidth, video.videoHeight);
    if (side) {
      const size = Math.min(side, SIZE);
      canvas.width = canvas.height = size;
      context.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, size, size);
      const found = jsQR(context.getImageData(0, 0, size, size).data, size, size);
      if (found?.data) onText(found.data);
    }
    if (!stopped) timer = window.setTimeout(read, 150);
  };
  read();
  return stop;
}
