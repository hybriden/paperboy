import argon2 from "argon2";

/** Argon2id parameters (OWASP-recommended baseline). */
const ARGON2_OPTS: argon2.HashOptions = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
};

export const hashPassword = (password: string): Promise<string> => argon2.hash(password, ARGON2_OPTS);
