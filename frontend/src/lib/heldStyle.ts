// Styles that only script can know, held by an animation: the CSP allows no style attribute.

/** Puts `keyframes` on an element for as long as the animation isn't cancelled. */
export const holding = (el: HTMLElement, keyframes: PropertyIndexedKeyframes) => el.animate(keyframes, { duration: 1, fill: 'both' });
export const hold = (animation: Animation, keyframes: PropertyIndexedKeyframes) => (animation.effect as KeyframeEffect).setKeyframes(keyframes);
