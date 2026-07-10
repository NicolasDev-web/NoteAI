import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useState,
} from "react";
import type { SlashCommandItem } from "./slashCommand";

interface SlashCommandListProps {
  items: SlashCommandItem[];
  command: (item: SlashCommandItem) => void;
}

/** Handle exposto ao `Suggestion` do TipTap para navegação por teclado. */
export interface SlashCommandListHandle {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean;
}

/**
 * Popup do menu `/` — lista filtrável renderizada pelo `Suggestion` do
 * TipTap via `ReactRenderer` + `tippy.js` (ver slashCommand.tsx).
 */
const SlashCommandList = forwardRef<SlashCommandListHandle, SlashCommandListProps>(
  ({ items, command }, ref) => {
    const [selected, setSelected] = useState(0);

    useEffect(() => setSelected(0), [items]);

    const select = (index: number) => {
      const item = items[index];
      if (item) command(item);
    };

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (event.key === "ArrowDown") {
          setSelected((prev) => (prev + 1) % items.length);
          return true;
        }
        if (event.key === "ArrowUp") {
          setSelected((prev) => (prev + items.length - 1) % items.length);
          return true;
        }
        if (event.key === "Enter") {
          select(selected);
          return true;
        }
        return false;
      },
    }));

    if (items.length === 0) {
      return (
        <div className="slash-menu">
          <div className="slash-empty">Nenhum comando encontrado</div>
        </div>
      );
    }

    return (
      <div className="slash-menu">
        {items.map((item, index) => (
          <button
            key={item.id}
            className={
              index === selected ? "slash-item slash-item-active" : "slash-item"
            }
            onMouseEnter={() => setSelected(index)}
            onClick={() => select(index)}
            type="button"
          >
            <span className="slash-item-title">{item.title}</span>
            {item.subtitle && (
              <span className="slash-item-subtitle">{item.subtitle}</span>
            )}
          </button>
        ))}
      </div>
    );
  },
);

SlashCommandList.displayName = "SlashCommandList";

export default SlashCommandList;
