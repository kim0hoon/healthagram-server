// Shared validation helpers.
export function isValidId(value) {
  return (
    typeof value === "string" &&
    /^[0-9]+$/.test(value)
  );
}

export function isJpeg(bytes) {
  return (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}
