// What X counts and charges in a post's text. An approximation of X's rules, for the page and for
// refusing early; X has the last word.

export const MAX_WEIGHT = 280;
const URL_WEIGHT = 23;
// an address with a scheme, or a bare domain that X would turn into a link
const LINK = /\bhttps?:\/\/\S+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|site|app|ai|de)\b(?:\/\S*)?/gi;
// one unit of weight; everything else weighs two
const LIGHT = /[\u0000-\u10ff\u2000-\u200d\u2010-\u201f\u2032-\u2037]/u;

export const hasLink = (text: string): boolean => text.match(LINK) !== null;

export function weight(text: string): number {
  const links = text.match(LINK)?.length ?? 0;
  let sum = links * URL_WEIGHT;
  for (const char of text.replace(LINK, "")) sum += LIGHT.test(char) ? 1 : 2;
  return sum;
}
