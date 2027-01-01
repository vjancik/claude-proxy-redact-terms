// Terminal colours. Plain text when output is piped or NO_COLOR is set; FORCE_COLOR overrides both.
const { NO_COLOR, FORCE_COLOR } = process.env;

const paint =
  (code: number) =>
  (text: string, stream: { isTTY?: boolean } = process.stdout) => {
    const enabled = FORCE_COLOR ? FORCE_COLOR !== "0" : !NO_COLOR && Boolean(stream.isTTY);
    return enabled ? `\x1b[${code}m${text}\x1b[0m` : text;
  };

export const red = paint(31);
export const green = paint(32);
export const yellow = paint(33);
export const dim = paint(2);
