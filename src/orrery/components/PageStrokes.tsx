export interface PageStrokesProps {
  names: string[];
  current: number;
  onSelect: (index: number) => void;
}

/**
 * Strokes count pages; the long stroke is where you are. Each stroke is a
 * button, so the pages are reachable without swiping.
 */
export function PageStrokes({ names, current, onSelect }: PageStrokesProps) {
  return (
    <div className="tal-strokes" role="group" aria-label="Pages">
      {names.map((name, index) => (
        <button
          key={name}
          type="button"
          className="tal-strokes__stroke"
          aria-label={`${name}, page ${index + 1} of ${names.length}`}
          aria-current={index === current ? "page" : undefined}
          onClick={() => onSelect(index)}
        />
      ))}
    </div>
  );
}
