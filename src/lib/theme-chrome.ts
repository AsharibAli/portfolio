/**
 * The browser chrome colour (meta theme-color) for each site theme, matching --background in
 * globals.css. The root layout renders one meta per theme, switched by `media`: as served, the
 * light one is on, because without JavaScript there is no data-theme and the page is light. With
 * JavaScript the site is dark unless the visitor chose light, whatever the OS prefers, so the
 * pre-paint script and ThemeToggle point the pair at the applied theme: the meta of that colour
 * gets media="all", the other "not all".
 *
 * Steer by `media`, never by `content`: React matches the server-rendered metas to its own during
 * hydration by their content, so a changed content orphans the server's meta (it then lingers in
 * <head>, even on portfolio routes after a client-side navigation) and React adds a duplicate.
 * Portfolio routes set their own theme-color without media, which the selector never matches.
 */
export const THEME_CHROME = { light: "#f7f3ef", dark: "#171311" } as const;

export const THEME_CHROME_SELECTOR = 'meta[name="theme-color"][media]';

/** The media value that switches a root theme-color meta on or off for the applied theme's colour. */
export const themeChromeMedia = (content: string | null, applied: string) => (content === applied ? "all" : "not all");
