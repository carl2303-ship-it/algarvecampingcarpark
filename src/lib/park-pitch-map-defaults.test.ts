import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyPitchTypeToSpot,
  spotEffectiveMaxAmperage,
  spotInventoryCategory,
  spotInventoryFromElectric,
} from "./park-pitch-map-defaults";

describe("spotInventoryFromElectric", () => {
  it("sets standard / 16A for electric pitches", () => {
    assert.deepEqual(spotInventoryFromElectric(true), {
      category: "standard",
      max_amperage: 16,
    });
  });

  it("sets sem_eletricidade / 0A without electricity", () => {
    assert.deepEqual(spotInventoryFromElectric(false), {
      category: "sem_eletricidade",
      max_amperage: 0,
    });
  });
});

describe("spotEffectiveMaxAmperage", () => {
  it("ignores stale 0A on electric pitches", () => {
    assert.equal(spotEffectiveMaxAmperage({ electric: true, max_amperage: 0 }), 16);
    assert.equal(spotEffectiveMaxAmperage({ electric: true, max_amperage: undefined }), 16);
  });

  it("keeps an explicit positive rating", () => {
    assert.equal(spotEffectiveMaxAmperage({ electric: true, max_amperage: 10 }), 10);
  });

  it("returns 0 without electricity", () => {
    assert.equal(spotEffectiveMaxAmperage({ electric: false, max_amperage: 16 }), 0);
  });
});

describe("spotInventoryCategory", () => {
  it("never keeps sem_eletricidade when electric is true", () => {
    assert.equal(
      spotInventoryCategory({ electric: true, category: "sem_eletricidade" }),
      "standard"
    );
  });

  it("keeps a custom electric category", () => {
    assert.equal(spotInventoryCategory({ electric: true, category: "vista_mar" }), "vista_mar");
  });
});

describe("applyPitchTypeToSpot", () => {
  it("syncs inventory fields with electricity + over 9m", () => {
    assert.deepEqual(applyPitchTypeToSpot(true, true), {
      zone_slug: "com-eletricidade",
      electric: true,
      over_9m: true,
      panoramic: false,
      category: "standard",
      max_amperage: 16,
    });
  });
});
