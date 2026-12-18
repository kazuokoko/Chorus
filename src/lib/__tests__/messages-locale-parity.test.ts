// Locale parity for the Task detail + Project Activity strings.
// Kiểm tra parity i18n cho các chuỗi Task detail + Project Activity.
//
// Every user-facing string must exist in all shipped locales (`en`, `zh`, `ko`,
// `ja`, `vi`) and keep the same ICU placeholders, otherwise a locale silently
// falls back to another language or renders a broken `{placeholder}`.

import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import ko from "../../../messages/ko.json";
import ja from "../../../messages/ja.json";
import vi from "../../../messages/vi.json";

type MessageTree = { [key: string]: string | MessageTree };

const locales: Record<string, MessageTree> = { en, zh, ko, ja, vi };

/** Flatten a locale tree into `dotted.key` → string. / Làm phẳng cây message. */
function flatten(tree: MessageTree, prefix = ""): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") flat[path] = value;
    else Object.assign(flat, flatten(value, path));
  }
  return flat;
}

/** Extract ICU placeholder names from a message. / Lấy tên placeholder ICU. */
function placeholders(message: string): string[] {
  return [...message.matchAll(/\{(\w+)[^}]*\}/g)].map((match) => match[1]).sort();
}

const flatLocales = Object.fromEntries(
  Object.entries(locales).map(([locale, tree]) => [locale, flatten(tree)]),
);

const FEATURE_KEYS = [
  "tasks.activityAndComments",
  "comments.title",
  "common.activity",
  "activity.title",
  "activity.subtitle",
  "activity.filters.title",
  "activity.filters.actor",
  "activity.filters.allActors",
  "activity.filters.entityType",
  "activity.filters.allEntityTypes",
  "activity.filters.entity",
  "activity.filters.allEntities",
  "activity.filters.entityDisabled",
  "activity.filters.searchEntities",
  "activity.filters.action",
  "activity.filters.allActions",
  "activity.filters.fromDate",
  "activity.filters.toDate",
  "activity.filters.reset",
  "activity.filters.noOptions",
  "activity.filters.entitySearchError",
  "activity.filters.invalidDateRange",
  "activity.pagination.previous",
  "activity.pagination.next",
  "activity.pagination.pageOf",
  "activity.pagination.totalActivities",
  "activity.actionOther",
];

describe("messages locale parity", () => {
  it.each(Object.keys(locales))("matches the English key set for %s", (locale) => {
    const baseKeys = Object.keys(flatLocales.en).sort();
    const localeKeys = Object.keys(flatLocales[locale]).sort();

    expect(localeKeys.filter((key) => !baseKeys.includes(key))).toEqual([]);
    expect(baseKeys.filter((key) => !localeKeys.includes(key))).toEqual([]);
  });

  it.each(Object.keys(locales))(
    "translates every Task detail / Project Activity key in %s",
    (locale) => {
      const flat = flatLocales[locale];
      const missing = FEATURE_KEYS.filter((key) => !flat[key]);
      expect(missing).toEqual([]);
      const untranslated =
        locale === "en" ? [] : FEATURE_KEYS.filter((key) => flat[key] === flatLocales.en[key]);
      // Some keys legitimately share a spelling across languages (e.g. "Idea"),
      // so only flag exact copies of English sentences.
      expect(untranslated.filter((key) => /\s/.test(flatLocales.en[key]))).toEqual([]);
    },
  );

  it.each(Object.keys(locales))("keeps ICU placeholders aligned for %s", (locale) => {
    const flat = flatLocales[locale];
    const mismatched = FEATURE_KEYS.filter((key) => {
      const expected = placeholders(flatLocales.en[key]).join(",");
      return placeholders(flat[key]).join(",") !== expected;
    });
    expect(mismatched).toEqual([]);
  });
});
