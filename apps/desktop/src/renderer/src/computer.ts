/** How the app calls the computer it runs on: "Mac" there, else "computer". */
export const computer = () =>
  typeof window === 'undefined' || window.desktop?.platform === 'darwin'
    ? 'Mac'
    : 'computer';
