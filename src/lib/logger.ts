const logger = {
  info: (...args: unknown[]) => console.error("[info]", ...args),
  warn: (...args: unknown[]) => console.error("[warn]", ...args),
  error: (...args: unknown[]) => console.error("[error]", ...args),
};

export default logger;
