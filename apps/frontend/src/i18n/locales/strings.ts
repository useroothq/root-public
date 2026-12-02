// The shape every non-English catalog must match: the same keys as English, every leaf a string.
// A key in English that German lacks is a type error here and a failing test in
// tests/i18n.test.ts.
export type Strings<T> = { [K in keyof T]: T[K] extends string ? string : Strings<T[K]> };
