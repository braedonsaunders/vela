/** The highest H.264 bitrate this device's decoder query accepts, whatever the level (Fire TV Stick 4K Select). */
const QUERY_BITRATE_LIMIT = 20_000_000;

type DecodingQuery = { video?: { bitrate?: number } };
export type MediaCapabilitiesHost = { decodingInfo(query: DecodingQuery): Promise<unknown> };

/** Shaka asks with a variant's declared peak, which in a film of 11 Mbit/s can be 21 for a moment. Vega then calls the
 * whole film unsupported, and nothing plays. Ask about the codec, size and rate at the bitrate it does answer for. */
export function askWithinBitrateLimit(host: MediaCapabilitiesHost) {
  const ask = host.decodingInfo.bind(host);
  host.decodingInfo = query => ask((query.video?.bitrate ?? 0) > QUERY_BITRATE_LIMIT
    ? { ...query, video: { ...query.video, bitrate: QUERY_BITRATE_LIMIT } } : query);
}
