import { describe, it, expect } from "vitest";
import {
  resolveSchemeMetric,
  schemeMetricForMovement,
  isInheritingScheme,
  withSchemeApplied,
  type SchemeRoutableMovement,
} from "./scheme-routing";

const mov = (
  overrides: Partial<SchemeRoutableMovement>
): SchemeRoutableMovement => ({
  metricType: "reps",
  supportedMetricTypes: null,
  prescribedReps: "",
  prescribedCaloriesMale: "",
  prescribedCaloriesFemale: "",
  prescribedDistanceMale: "",
  prescribedDistanceFemale: "",
  ...overrides,
});

describe("resolveSchemeMetric", () => {
  it("routes to reps when reps is supported", () => {
    expect(resolveSchemeMetric(["reps"])).toBe("reps");
    expect(resolveSchemeMetric(["reps", "calories"])).toBe("reps");
  });

  it("treats weighted movements as reps-scored (for_load waves)", () => {
    expect(resolveSchemeMetric(["weight"])).toBe("reps");
  });

  it("routes to calories when reps is not supported but calories is", () => {
    expect(resolveSchemeMetric(["calories", "distance"])).toBe("calories");
  });

  it("routes to distance when only distance is supported", () => {
    expect(resolveSchemeMetric(["distance"])).toBe("distance");
  });

  it("returns null for duration-only movements (Rest, Plank)", () => {
    expect(resolveSchemeMetric(["duration"])).toBeNull();
  });
});

describe("schemeMetricForMovement", () => {
  it("prefers supportedMetricTypes over the single metricType", () => {
    expect(
      schemeMetricForMovement(
        mov({ metricType: "reps", supportedMetricTypes: ["calories"] })
      )
    ).toBe("calories");
  });

  it("falls back to metricType when supportedMetricTypes is empty", () => {
    expect(
      schemeMetricForMovement(
        mov({ metricType: "calories", supportedMetricTypes: [] })
      )
    ).toBe("calories");
  });
});

describe("withSchemeApplied", () => {
  it("writes a rep scheme into prescribedReps for a rep movement", () => {
    const out = withSchemeApplied(
      mov({ metricType: "reps", supportedMetricTypes: ["reps"] }),
      "21-15-9"
    );
    expect(out.prescribedReps).toBe("21-15-9");
    expect(out.prescribedCaloriesMale).toBe("");
  });

  it("routes the scheme into both gendered calorie fields for a rower", () => {
    const out = withSchemeApplied(
      mov({ metricType: "calories", supportedMetricTypes: ["calories"] }),
      "21-15-9"
    );
    expect(out.prescribedCaloriesMale).toBe("21-15-9");
    expect(out.prescribedCaloriesFemale).toBe("21-15-9");
    expect(out.prescribedReps).toBe("");
  });

  it("routes the scheme into distance fields for a run", () => {
    const out = withSchemeApplied(
      mov({ metricType: "distance", supportedMetricTypes: ["distance"] }),
      "800-400-200"
    );
    expect(out.prescribedDistanceMale).toBe("800-400-200");
    expect(out.prescribedReps).toBe("");
  });

  it("leaves duration-only movements untouched", () => {
    const plank = mov({
      metricType: "duration",
      supportedMetricTypes: ["duration"],
    });
    expect(withSchemeApplied(plank, "21-15-9")).toBe(plank);
  });
});

describe("isInheritingScheme", () => {
  it("treats an empty scheme field as inheriting", () => {
    expect(
      isInheritingScheme(
        mov({ metricType: "calories", supportedMetricTypes: ["calories"] }),
        "21-15-9"
      )
    ).toBe(true);
  });

  it("treats a matching scheme field as inheriting", () => {
    expect(
      isInheritingScheme(
        mov({
          metricType: "calories",
          supportedMetricTypes: ["calories"],
          prescribedCaloriesMale: "21-15-9",
        }),
        "21-15-9"
      )
    ).toBe(true);
  });

  it("treats a divergent per-movement prescription as NOT inheriting", () => {
    expect(
      isInheritingScheme(
        mov({
          metricType: "calories",
          supportedMetricTypes: ["calories"],
          prescribedCaloriesMale: "30",
        }),
        "21-15-9"
      )
    ).toBe(false);
  });

  it("checks the reps field for a rep movement, not calories", () => {
    expect(
      isInheritingScheme(
        mov({
          metricType: "reps",
          supportedMetricTypes: ["reps"],
          prescribedReps: "5-5-5",
          prescribedCaloriesMale: "21-15-9",
        }),
        "21-15-9"
      )
    ).toBe(false);
  });

  it("returns false for duration-only movements", () => {
    expect(
      isInheritingScheme(
        mov({ metricType: "duration", supportedMetricTypes: ["duration"] }),
        "21-15-9"
      )
    ).toBe(false);
  });
});
