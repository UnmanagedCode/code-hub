/** What scrolls an element: the pane it is in, else the page. Either fills the window's height, so `innerHeight` is its own. */
export const scrollerOf = (el: Element): HTMLElement => el.closest<HTMLElement>('[data-scroll]') ?? document.documentElement;
