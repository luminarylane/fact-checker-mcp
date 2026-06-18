import { describe, it, expect } from "vitest";
import { wrapUntrusted } from "../lib/safety.js";

describe("wrapUntrusted", () => {
  it("wraps content with EXTCONTENT markers", () => {
    const result = wrapUntrusted("Hello world", "test-source");
    expect(result).toMatch(/^<<<EXTCONTENT_[a-f0-9]{12}>>>/);
    expect(result).toMatch(/<<<\/EXTCONTENT_[a-f0-9]{12}>>>$/);
  });

  it("includes the source label", () => {
    const result = wrapUntrusted("Some content", "wikipedia");
    expect(result).toContain("[Source: wikipedia]");
  });

  it("preserves the original content", () => {
    const content = "The Earth orbits the Sun at 150 million km.";
    const result = wrapUntrusted(content, "science-source");
    expect(result).toContain(content);
  });

  it("produces deterministic hashes for the same content", () => {
    const a = wrapUntrusted("same content", "src1");
    const b = wrapUntrusted("same content", "src2");
    const hashA = a.match(/EXTCONTENT_([a-f0-9]{12})/)?.[1];
    const hashB = b.match(/EXTCONTENT_([a-f0-9]{12})/)?.[1];
    expect(hashA).toBe(hashB);
  });

  it("produces different hashes for different content", () => {
    const a = wrapUntrusted("content A", "src");
    const b = wrapUntrusted("content B", "src");
    const hashA = a.match(/EXTCONTENT_([a-f0-9]{12})/)?.[1];
    const hashB = b.match(/EXTCONTENT_([a-f0-9]{12})/)?.[1];
    expect(hashA).not.toBe(hashB);
  });

  it("uses 12-character hex hash", () => {
    const result = wrapUntrusted("test", "src");
    const hash = result.match(/EXTCONTENT_([a-f0-9]+)>>>/)?.[1];
    expect(hash).toHaveLength(12);
  });
});
