import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localeFromAcceptLanguage, qrLandingLocaleRedirect } from "./accept-language";

describe("localeFromAcceptLanguage", () => {
  it("reads the phone language", () => {
    assert.equal(localeFromAcceptLanguage("fr-FR,fr;q=0.9,en;q=0.8"), "fr");
    assert.equal(localeFromAcceptLanguage("de-DE,de;q=0.9"), "de");
    assert.equal(localeFromAcceptLanguage("es-ES,es;q=0.9,en;q=0.8"), "es");
    assert.equal(localeFromAcceptLanguage("pt-PT,pt;q=0.9"), "pt");
    assert.equal(localeFromAcceptLanguage("en-GB,en;q=0.9"), "en");
  });

  it("honours quality values", () => {
    assert.equal(localeFromAcceptLanguage("en;q=0.4,fr;q=0.9"), "fr");
  });

  it("falls back to English when the language is not on the site", () => {
    assert.equal(localeFromAcceptLanguage("nl-NL,nl;q=0.9"), "en");
    assert.equal(localeFromAcceptLanguage("it-IT"), "en");
    assert.equal(localeFromAcceptLanguage(null), "en");
  });
});

describe("qrLandingLocaleRedirect", () => {
  it("sends /gate and /reception to the phone language", () => {
    assert.equal(qrLandingLocaleRedirect("/gate", "fr-FR,fr;q=0.9"), "/fr/gate");
    assert.equal(qrLandingLocaleRedirect("/reception", "de-DE"), "/de/reception");
  });

  it("leaves Portuguese phones on the default path", () => {
    assert.equal(qrLandingLocaleRedirect("/gate", "pt-PT,pt;q=0.9"), null);
  });

  it("does not redirect already localised pages", () => {
    assert.equal(qrLandingLocaleRedirect("/fr/gate", "de-DE"), null);
    assert.equal(qrLandingLocaleRedirect("/book", "fr-FR"), null);
  });
});
