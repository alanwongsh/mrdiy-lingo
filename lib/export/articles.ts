import ExcelJS from "exceljs";
import type { SourceContentFields } from "@/lib/types";

// Same order as the import sample, so an exported file can be imported again.
const SOURCE_COLUMNS = [
  "title",
  "source_language",
  "market",
  "content_type",
  "status",
  "summary",
  "body",
  "seo_title",
  "seo_description",
] as const;

const TRANSLATION_FIELDS = [
  "title",
  "summary",
  "body",
  "seo_title",
  "seo_description",
] as const satisfies readonly (keyof SourceContentFields)[];

export type ArticleExportRow = {
  title: string;
  source_language: string;
  market: string;
  content_type: string;
  status: string;
  source_content: SourceContentFields;
  target_languages: string[];
  translations: Array<
    {
      language_code: string;
    } & SourceContentFields
  >;
};

function languageColumns(articles: ArticleExportRow[]): string[] {
  const codes = new Set<string>();
  for (const article of articles) {
    for (const code of article.target_languages) {
      if (code && code !== article.source_language) codes.add(code);
    }
    for (const translation of article.translations) {
      if (translation.language_code !== article.source_language) {
        codes.add(translation.language_code);
      }
    }
  }
  return [...codes].sort((a, b) => a.localeCompare(b));
}

export async function buildArticleWorkbook(articles: ArticleExportRow[]): Promise<{
  base64: string;
  columns: string[];
}> {
  const langs = languageColumns(articles);
  const columns = [
    ...SOURCE_COLUMNS,
    ...langs.flatMap((code) =>
      TRANSLATION_FIELDS.map((field) => `${code}_${field}`)
    ),
  ];

  const rows = articles.map((article) => {
    const source = article.source_content;
    const record: Record<string, string> = {
      title: article.title,
      source_language: article.source_language,
      market: article.market,
      content_type: article.content_type,
      status: article.status,
      summary: source.summary ?? "",
      body: source.body ?? "",
      seo_title: source.seo_title ?? "",
      seo_description: source.seo_description ?? "",
    };
    const byLang = new Map(
      article.translations.map((translation) => [
        translation.language_code,
        translation,
      ])
    );
    for (const code of langs) {
      const translation = byLang.get(code);
      for (const field of TRANSLATION_FIELDS) {
        record[`${code}_${field}`] = translation?.[field] ?? "";
      }
    }
    return record;
  });

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Articles");
  sheet.addRow(columns);
  for (const row of rows) sheet.addRow(columns.map((column) => row[column] ?? ""));
  const base64 = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
  return { base64, columns };
}
