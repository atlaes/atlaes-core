// Browser-side helpers for the Signature step: blank canvases are rejected
// before anything is sent to POST /signatures/upload.

// True when at least one pixel is not fully transparent. The drawn
// signature canvas is transparent until the user actually leaves ink, so a
// click without movement (which still fires mouseup) stays "blank".
export function canvasHasInk(canvas: HTMLCanvasElement): boolean {
  const { width, height } = canvas;
  if (!width || !height) return false;
  const context = canvas.getContext('2d');
  if (!context) return false;
  const { data } = context.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return true;
  }
  return false;
}
