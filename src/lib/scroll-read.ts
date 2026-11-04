// "Mark read when scrolled past": a post counts as passed when it left the top of the screen while the page scrolled down. Pure.

// `bottom` is the row's bottom edge now, `delta` how far the page scrolled down since the last check, `top` the top edge of the screen.
// The row crossed if its bottom is at or above the top now but was below it before the scroll (bottom + delta). A row that was already
// above the top (the page was restored part-way, or the list was redrawn) did not cross, and scrolling up never crosses.
export const crossedTop = (bottom: number, delta: number, top = 0): boolean => delta > 0 && bottom <= top && bottom + delta > top;
