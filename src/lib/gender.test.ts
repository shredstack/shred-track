// Locks the gender mappings now that users.gender is the single source of
// truth. Every representation (HYROX "women"/"men", score "M"/"F") derives
// from the canonical account gender through these helpers, so a regression
// here would silently desync a subsystem.

import { describe, it, expect } from "vitest";
import {
  normalizeAccountGender,
  toHyroxGender,
  fromHyroxGender,
  toScoreGender,
} from "./gender";

describe("normalizeAccountGender", () => {
  it("passes through canonical values", () => {
    expect(normalizeAccountGender("male")).toBe("male");
    expect(normalizeAccountGender("female")).toBe("female");
    expect(normalizeAccountGender("other")).toBe("other");
  });

  it("tolerates HYROX spellings so legacy/mis-routed rows still resolve", () => {
    expect(normalizeAccountGender("men")).toBe("male");
    expect(normalizeAccountGender("women")).toBe("female");
  });

  it("returns null for unset or unknown values", () => {
    expect(normalizeAccountGender(null)).toBeNull();
    expect(normalizeAccountGender(undefined)).toBeNull();
    expect(normalizeAccountGender("")).toBeNull();
    expect(normalizeAccountGender("nonbinary")).toBeNull();
  });
});

describe("toHyroxGender", () => {
  it("maps to a HYROX division side", () => {
    expect(toHyroxGender("male")).toBe("men");
    expect(toHyroxGender("female")).toBe("women");
  });

  it("has no canonical side for 'other' or unset", () => {
    expect(toHyroxGender("other")).toBeNull();
    expect(toHyroxGender(null)).toBeNull();
  });
});

describe("fromHyroxGender", () => {
  it("maps a HYROX side back to account gender", () => {
    expect(fromHyroxGender("men")).toBe("male");
    expect(fromHyroxGender("women")).toBe("female");
  });

  it("round-trips with toHyroxGender for binary genders", () => {
    for (const g of ["male", "female"] as const) {
      expect(fromHyroxGender(toHyroxGender(g))).toBe(g);
    }
  });

  it("is null for unset input", () => {
    expect(fromHyroxGender(null)).toBeNull();
  });
});

describe("toScoreGender", () => {
  it("maps to a gendered-Rx side", () => {
    expect(toScoreGender("male")).toBe("M");
    expect(toScoreGender("female")).toBe("F");
  });

  it("has no side for 'other' (caller lets the athlete pick) or unset", () => {
    expect(toScoreGender("other")).toBeNull();
    expect(toScoreGender(null)).toBeNull();
  });
});
