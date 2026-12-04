/** Pop the entry that is open. Only an entry with no back history needs a landing route. */
export function returnToPrevious<Href>(
  router: { canGoBack(): boolean; back(): void; replace(href: Href): void },
  landing: () => Href,
): void {
  if (router.canGoBack()) router.back();
  else router.replace(landing());
}
