/**
 * Makes `handle` change the share of `element` that is before it. The share is
 * the CSS variable `name`, from 0 to 1, and the browser remembers it. A double
 * click goes back to the share in the CSS.
 */
export function createSplit(handle, element, name) {
  const key = `split:${name}`;
  const vertical = handle.ariaOrientation === "vertical";
  const set = (share) => {
    const limited = Math.min(0.85, Math.max(0.15, share));
    element.style.setProperty(name, limited);
    localStorage[key] = limited;
  };
  if (localStorage[key]) set(Number(localStorage[key]));

  // The two sides share the space from the start of one to the end of the other.
  const [first, second] = [handle.previousElementSibling, handle.nextElementSibling];
  const shareAt = ({ clientX, clientY }) => {
    const [a, b] = [first.getBoundingClientRect(), second.getBoundingClientRect()];
    return vertical ? (clientX - a.left) / (b.right - a.left) : (clientY - a.top) / (b.bottom - a.top);
  };
  handle.onpointerdown = (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = (move) => set(shareAt(move));
  };
  handle.onlostpointercapture = () => { handle.onpointermove = null; };
  handle.ondblclick = () => {
    element.style.removeProperty(name);
    localStorage.removeItem(key);
  };
  handle.onkeydown = (event) => {
    const step = { ArrowLeft: -0.02, ArrowUp: -0.02, ArrowRight: 0.02, ArrowDown: 0.02 }[event.key];
    if (!step) return;
    event.preventDefault();
    set(Number(getComputedStyle(element).getPropertyValue(name)) + step);
  };
}
