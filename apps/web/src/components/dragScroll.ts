import { useEffect, type RefObject } from 'react'

/** Movement before a press becomes a drag; less than this is still a click */
const THRESHOLD = 4
/** Velocity kept per 16 ms frame of glide after release */
const FRICTION = 0.92

/**
 * Drag a horizontally scrolling element to pan it, with a short glide after release. A press that
 * moves less than a few pixels stays a click, so buttons inside keep working; after a real drag the
 * click that follows is swallowed so letting go over an event does not open it. Mouse and pen only:
 * touch already pans natively. Wheel, trackpad and keyboard scrolling are untouched.
 */
export function useDragScroll(ref: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    let startX = 0, startScroll = 0, pointer: number | null = null, dragging = false
    let samples: { x: number; t: number }[] = []
    let glide = 0
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

    const stopGlide = () => { if (glide) cancelAnimationFrame(glide); glide = 0 }
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0) return
      stopGlide()
      pointer = e.pointerId; dragging = false
      startX = e.clientX; startScroll = el.scrollLeft
      samples = [{ x: e.clientX, t: e.timeStamp }]
    }
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      const dx = e.clientX - startX
      if (!dragging) {
        if (Math.abs(dx) < THRESHOLD) return
        dragging = true
        el.setPointerCapture(e.pointerId)
        el.classList.add('dragging')
      }
      e.preventDefault()
      el.scrollLeft = startScroll - dx
      samples.push({ x: e.clientX, t: e.timeStamp })
      if (samples.length > 6) samples.shift()
    }
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      pointer = null
      if (!dragging) return
      el.classList.remove('dragging')
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
      // The click that follows a drag is not a click
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault() }
      el.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 0)
      if (e.type === 'pointercancel' || reduced) return
      // Glide on at the release speed, slowing to a stop
      const first = samples[0], last = samples.at(-1)
      const dt = first && last ? last.t - first.t : 0
      let v = dt > 0 && e.timeStamp - last!.t < 80 ? ((last!.x - first!.x) / dt) * 16 : 0
      const step = () => {
        if (Math.abs(v) < 0.5) { glide = 0; return }
        const before = el.scrollLeft
        el.scrollLeft -= v
        if (el.scrollLeft === before) { glide = 0; return }
        v *= FRICTION
        glide = requestAnimationFrame(step)
      }
      glide = requestAnimationFrame(step)
    }
    // Native image/text dragging would fight the pan
    const dragstart = (e: DragEvent) => e.preventDefault()

    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    el.addEventListener('wheel', stopGlide, { passive: true })
    el.addEventListener('dragstart', dragstart)
    return () => {
      stopGlide()
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.removeEventListener('wheel', stopGlide)
      el.removeEventListener('dragstart', dragstart)
    }
  }, [ref, enabled])
}
