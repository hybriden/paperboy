export function hostOf(input: RequestInfo | URL): string {
  return new URL(input instanceof Request ? input.url : String(input)).hostname;
}
