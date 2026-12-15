export const defaultReadingLayout = Object.freeze({
  fontSize: 16,
  lineHeight: 1.7,
  width: 780,
  fullWidth: false
});

export function normalizeReadingLayout(values) {
  const number = (key, min, max) => {
    const value = values?.[key];
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : defaultReadingLayout[key];
  };
  return {
    fontSize: number("fontSize", 12, 30),
    lineHeight: number("lineHeight", 1.2, 2.4),
    width: number("width", 480, 1600),
    fullWidth: values?.fullWidth === true
  };
}
