export function visitorAddressHeader(visitorIp: string | undefined): Record<string, string> {
  return visitorIp && /^[0-9a-f.:]{2,45}$/i.test(visitorIp) ? { "x-forwarded-for": visitorIp } : {};
}
