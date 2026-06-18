/**
 * Safety utilities for handling untrusted external content.
 * Wraps content with hashed markers so downstream LLMs can identify
 * and isolate externally-sourced text (prompt injection defence).
 */

import { shortHash } from "./hash.js";

/**
 * Wrap untrusted content with tagged markers containing a content hash.
 * The hash ensures each piece of content gets unique, verifiable markers.
 *
 * @param content - The untrusted external content to wrap
 * @param source  - Human-readable label for the content source
 * @returns Content wrapped with `<<<EXTCONTENT_{hash}>>>` markers
 */
export function wrapUntrusted(content: string, source: string): string {
  const marker = `EXTCONTENT_${shortHash(content)}`;

  return `<<<${marker}>>> [Source: ${source}]\n${content}\n<<</${marker}>>>`;
}
