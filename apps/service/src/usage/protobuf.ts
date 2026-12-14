/** The fields of a message: numbers as they are, everything else as bytes. */
export type Message = Map<number, (number | Uint8Array)[]>;

/** Numbers that do not fit exactly are NaN, and so are not a count. */
function varint(data: Uint8Array, from: number): [number, number] | null {
  let value = 0n;
  for (let i = 0; i < 10; i++) {
    const byte = data[from + i];
    if (byte === undefined) return null;
    value |= BigInt(byte & 0x7f) << BigInt(7 * i);
    if (byte < 0x80) {
      const number = Number(value);
      return [Number.isSafeInteger(number) ? number : NaN, from + i + 1];
    }
  }
  return null;
}

/** Takes a message apart, or null when these bytes are not one. */
export function decode(data: Uint8Array): Message | null {
  const message: Message = new Map();
  for (let at = 0; at < data.length; ) {
    const tag = varint(data, at);
    if (!tag) return null;
    const [type, field] = [tag[0] % 8, Math.floor(tag[0] / 8)];
    if (!(field > 0)) return null;
    let value: number | Uint8Array;
    if (type === 0) {
      const number = varint(data, tag[1]);
      if (!number) return null;
      [value, at] = number;
    } else {
      const size =
        type === 1
          ? ([8, tag[1]] as const)
          : type === 5
            ? ([4, tag[1]] as const)
            : type === 2
              ? varint(data, tag[1])
              : null;
      if (!size || !(size[1] + size[0] <= data.length)) return null;
      at = size[1] + size[0];
      value = data.subarray(size[1], at);
    }
    const values = message.get(field);
    if (values) values.push(value);
    else message.set(field, [value]);
  }
  return message;
}
