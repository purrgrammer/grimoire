import { useState, useEffect } from "react";
import { highlightCode } from "@/lib/shiki";

interface UseHighlightedCodeResult {
  html: string | null;
  loading: boolean;
  error: Error | null;
}

/**
 * Hook to highlight code asynchronously with lazy language loading
 *
 * @example
 * const { html, loading } = useHighlightedCode(code, "typescript")
 * if (loading) return <pre>{code}</pre>
 * return <div dangerouslySetInnerHTML={{ __html: html }} />
 */
export function useHighlightedCode(
  code: string,
  language: string | null | undefined,
): UseHighlightedCodeResult {
  const [html, setHtml] = useState<string | null>(null);
  // The input the last result (or error) belongs to: anything else is loading.
  const [settled, setSettled] = useState<{
    code: string;
    language: string | null | undefined;
    error: Error | null;
  } | null>(null);
  const current =
    settled?.code === code && settled.language === language ? settled : null;

  useEffect(() => {
    let cancelled = false;

    highlightCode(code, language)
      .then((result) => {
        if (!cancelled) {
          setHtml(result);
          setSettled({ code, language, error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSettled({
            code,
            language,
            error: err instanceof Error ? err : new Error(String(err)),
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, language]);

  return { html, loading: !current, error: current?.error ?? null };
}
