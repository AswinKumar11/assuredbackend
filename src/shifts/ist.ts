const IST_OFFSET_MS = 330 * 60_000;

/** ISO-8601 with an explicit +05:30 offset. The API never sends a bare local time. */
export const formatIst = (date: Date): string =>
  new Date(date.getTime() + IST_OFFSET_MS).toISOString().replace(/\.\d{3}Z$/, '+05:30');

export const startOfIstDay = (date: Date): Date => {
  const shifted = date.getTime() + IST_OFFSET_MS;
  return new Date(shifted - (shifted % 86_400_000) - IST_OFFSET_MS);
};
