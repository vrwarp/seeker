/**
 * The stand-in for a projector when rehearsing: what the in-memory presenter is showing, and nothing else.
 *
 * It asks `/api/status` twice a second. When the server does not answer, the last slide stays up, as it would on
 * a real screen.
 */

const slide = document.getElementById('slide');
const NOTHING = '(nothing on screen)';
const NO_SCREEN = '(the screen view needs the in-memory presenter)';

let shown = { text: NOTHING, empty: true };

/** The largest type at which the slide fits the window, lines unbroken when they are short enough to be lyrics. */
function fitToWindow() {
  if (shown.empty) {
    slide.style.fontSize = '';
    slide.style.whiteSpace = '';
    return;
  }
  const longest = Math.max(...shown.text.split('\n').map((line) => line.length));
  slide.style.whiteSpace = longest <= 48 ? 'pre' : 'pre-line';
  const width = window.innerWidth * 0.92;
  const height = window.innerHeight * 0.88;
  let low = 10;
  let high = Math.max(low, Math.floor(window.innerHeight * 0.3));
  while (low < high) {
    const size = Math.ceil((low + high) / 2);
    slide.style.fontSize = `${size}px`;
    if (slide.scrollWidth <= width && slide.offsetHeight <= height) low = size;
    else high = size - 1;
  }
  slide.style.fontSize = `${low}px`;
}

function show(text, empty) {
  if (shown.text === text && shown.empty === empty) return;
  shown = { text, empty };
  slide.textContent = text;
  slide.dataset.empty = String(empty);
  fitToWindow();
}

async function look() {
  try {
    const response = await fetch('/api/status', { cache: 'no-store' });
    if (!response.ok) return;
    const { screen } = await response.json();
    if (!screen) show(NO_SCREEN, true);
    else if (!screen.slide) show(NOTHING, true);
    else show(screen.slide.text, false);
  } catch {
    // Out of contact: leave the slide where it is.
  }
}

window.addEventListener('resize', fitToWindow);
setInterval(look, 500);
look();
