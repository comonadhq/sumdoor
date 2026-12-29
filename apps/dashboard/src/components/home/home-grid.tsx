"use client";

import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@sumdoor/ui/components/button";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  GripVerticalIcon,
  PlusIcon,
  SettingsIcon,
} from "@sumdoor/ui/components/icons";
import { cn } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { displayPreferencesOptedOut } from "../../lib/display-preferences";
import {
  CLEAR_LAYOUT,
  defaultLayout,
  type HomeDefault,
  type HomeItem,
  type HomePeriod,
  layoutCookie,
} from "../../lib/home-layout";
import type { WidgetId } from "../widgets/registry";

interface Card extends HomeDefault {
  title: string;
  slot: ReactNode;
}

const CardContext = createContext<{
  title: string;
  period: HomePeriod;
  choose: (period: HomePeriod) => void;
} | null>(null);

export function useHomeCard() {
  const value = useContext(CardContext);
  if (!value) throw new Error("Missing Home grid");
  return value;
}

function SortableCard({
  card,
  item,
  editing,
  first,
  last,
  move,
  update,
}: {
  card: Card;
  item: HomeItem;
  editing: boolean;
  first: boolean;
  last: boolean;
  move: (direction: number) => void;
  update: (changes: Partial<Omit<HomeItem, "id">>) => void;
}) {
  const t = useTranslations("reports.home");
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } =
    useSortable({ id: item.id, disabled: !editing, transition: null });
  const name = { name: card.title };
  return (
    <div
      ref={setNodeRef}
      data-home-card={item.id}
      data-span={item.span}
      className={cn(
        "min-w-0",
        item.span === 4 ? "md:col-span-4" : item.span === 8 ? "md:col-span-8" : "md:col-span-12",
        isDragging && "relative z-10",
      )}
      style={{ transform: CSS.Translate.toString(transform) }}
    >
      {editing && (
        <div
          className="mb-2 flex flex-wrap items-center gap-1"
          role="group"
          aria-label={card.title}
        >
          <Button
            variant="outline"
            size="icon-sm"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-roledescription={t("draggable")}
            className="touch-none cursor-grab"
            aria-label={t("drag", name)}
          >
            <GripVerticalIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={first}
            aria-label={t("up", name)}
            onClick={() => move(-1)}
          >
            <ChevronUpIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={last}
            aria-label={t("down", name)}
            onClick={() => move(1)}
          >
            <ChevronDownIcon />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="hidden md:inline-flex"
            aria-label={t("size", { ...name, span: item.span })}
            onClick={() => update({ span: item.span === 4 ? 8 : item.span === 8 ? 12 : 4 })}
          >
            {t("columns", { span: item.span })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-label={t("hide", name)}
            onClick={() => update({ hidden: true })}
          >
            {t("hideWord")}
          </Button>
        </div>
      )}
      <CardContext.Provider
        value={{
          title: card.title,
          period: item.period ?? "month",
          choose: (period) => update({ period }),
        }}
      >
        {card.slot}
      </CardContext.Provider>
    </div>
  );
}

export function HomeGrid({
  initial,
  cards,
  children,
}: {
  initial: HomeItem[];
  cards: Card[];
  children: ReactNode;
}) {
  const t = useTranslations();
  const [items, setItems] = useState(initial);
  const [editing, edit] = useState(false);
  const suppressed = useRef(false);
  useEffect(() => {
    if (displayPreferencesOptedOut(document.cookie)) {
      suppressed.current = true;
      document.cookie = CLEAR_LAYOUT;
    }
  }, []);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const visible = items.filter((item) => !item.hidden);
  const available = cards.filter((card) => !visible.some((item) => item.id === card.id));
  const title = (id: string | number) => cards.find((card) => card.id === id)?.title ?? "";

  function apply(change: ((rows: HomeItem[]) => HomeItem[]) | null) {
    const cookies = document.cookie;
    const blocked = displayPreferencesOptedOut(cookies);
    const source = suppressed.current && !blocked ? defaultLayout(cards) : items;
    const next = change ? change(source) : defaultLayout(cards);
    suppressed.current = blocked;
    setItems(next);
    document.cookie = layoutCookie(cookies, change ? next : null);
  }

  function move(id: string | number, to: string | number | undefined) {
    if (!to || to === id) return;
    apply((rows) => {
      const start = rows.findIndex((row) => row.id === id);
      const end = rows.findIndex((row) => row.id === to);
      return start < 0 || end < 0 ? rows : arrayMove(rows, start, end);
    });
  }
  function update(id: WidgetId, changes: Partial<Omit<HomeItem, "id">>) {
    apply((rows) => rows.map((row) => (row.id === id ? { ...row, ...changes } : row)));
  }

  return (
    <section aria-label={t("shell.home.widgetsRegionAria")} className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {editing && (
          <Button variant="ghost" size="sm" onClick={() => apply(null)}>
            {t("reports.home.reset")}
          </Button>
        )}
        <Button variant="outline" size="sm" aria-pressed={editing} onClick={() => edit(!editing)}>
          <SettingsIcon />
          {editing ? t("reports.home.done") : t("reports.home.customise")}
        </Button>
      </div>
      {editing && available.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border p-3">
          {available.map((card) => {
            const saved = items.some((row) => row.id === card.id);
            const name = { name: card.title };
            return (
              <Button
                key={card.id}
                variant="outline"
                size="sm"
                onClick={() => {
                  if (saved) update(card.id, { hidden: false });
                  else
                    apply((rows) => [
                      ...rows,
                      { id: card.id, span: card.defaultSpan, hidden: false },
                    ]);
                }}
              >
                <PlusIcon />
                {saved ? t("reports.home.show", name) : t("reports.home.add", name)}
              </Button>
            );
          })}
        </div>
      )}
      <DndContext
        id="home-grid"
        sensors={sensors}
        collisionDetection={closestCenter}
        accessibility={{
          screenReaderInstructions: { draggable: t("reports.home.instructions") },
          announcements: {
            onDragStart: ({ active }) => t("reports.home.picked", { name: title(active.id) }),
            onDragOver: ({ over }) =>
              over ? t("reports.home.over", { name: title(over.id) }) : undefined,
            onDragEnd: ({ active, over }) =>
              over
                ? t("reports.home.dropped", {
                    name: title(active.id),
                    position: visible.findIndex((row) => row.id === over.id) + 1,
                  })
                : t("reports.home.cancelled"),
            onDragCancel: () => t("reports.home.cancelled"),
          },
        }}
        onDragEnd={({ active, over }) => move(active.id, over?.id)}
      >
        <div data-slot="home-widgets-grid" className="grid grid-cols-1 gap-4 md:grid-cols-12">
          {children}
          <SortableContext items={visible} strategy={rectSortingStrategy}>
            {visible.map((item, index) => {
              const card = cards.find((card) => card.id === item.id);
              return (
                card && (
                  <SortableCard
                    key={item.id}
                    item={item}
                    card={card}
                    editing={editing}
                    first={index === 0}
                    last={index === visible.length - 1}
                    move={(direction) => move(item.id, visible[index + direction]?.id)}
                    update={(changes) => update(item.id, changes)}
                  />
                )
              );
            })}
          </SortableContext>
        </div>
      </DndContext>
    </section>
  );
}
