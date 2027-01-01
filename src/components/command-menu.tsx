"use client";

import * as React from "react";
import { CommandIcon } from "lucide-react";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Button } from "./ui/button";

interface Props {
  links: { url: string; title: string }[];
}

export type CommandMenuState =
  | { readonly kind: "closed" }
  | { readonly kind: "open" }
  | { readonly kind: "printing" };

export type CommandMenuEvent =
  | { readonly type: "TOGGLE" }
  | { readonly type: "SET_OPEN"; readonly open: boolean }
  | { readonly type: "REQUEST_PRINT" }
  | { readonly type: "PRINT_DISPATCHED" };

export function commandMenuReducer(
  state: CommandMenuState,
  event: CommandMenuEvent,
): CommandMenuState {
  switch (event.type) {
    case "TOGGLE":
      return state.kind === "open" ? { kind: "closed" } : { kind: "open" };
    case "SET_OPEN":
      if (state.kind === "printing" && !event.open) return state;
      return event.open ? { kind: "open" } : { kind: "closed" };
    case "REQUEST_PRINT":
      return { kind: "printing" };
    case "PRINT_DISPATCHED":
      return { kind: "closed" };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

export const CommandMenu = ({ links }: Props) => {
  const [state, dispatch] = React.useReducer(commandMenuReducer, { kind: "closed" });

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "j" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        dispatch({ type: "TOGGLE" });
      }
    };

    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, []);

  // Wait two frames after closing the modal dialog so its backdrop/portal is
  // removed from the DOM before the browser captures the print layout.
  React.useEffect(() => {
    if (state.kind !== "printing") return;
    let frame2 = 0;
    const frame1 = window.requestAnimationFrame(() => {
      frame2 = window.requestAnimationFrame(() => {
        dispatch({ type: "PRINT_DISPATCHED" });
        window.print();
      });
    });
    return () => {
      window.cancelAnimationFrame(frame1);
      if (frame2) window.cancelAnimationFrame(frame2);
    };
  }, [state.kind]);

  return (
    <>
      <Button
        onClick={() => dispatch({ type: "TOGGLE" })}
        variant="outline"
        size="icon"
        data-menu-state={state.kind}
        className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-3 z-50 flex rounded-full shadow-lg print:hidden sm:bottom-4 sm:left-auto sm:right-4"
        aria-label="Open quick actions menu"
      >
        <CommandIcon className="h-5 w-5 sm:h-6 sm:w-6" />
      </Button>
      <CommandDialog
        open={state.kind === "open"}
        onOpenChange={(open) => dispatch({ type: "SET_OPEN", open })}
        modal={true}
      >
        <CommandInput placeholder="Search links or actions..." />
        <CommandList>
          <CommandEmpty>No results found.</CommandEmpty>
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => dispatch({ type: "REQUEST_PRINT" })}>
              <span>Print profile</span>
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="Links">
            {links.map(({ url, title }) => (
              <CommandItem
                key={url}
                onSelect={() => {
                  dispatch({ type: "SET_OPEN", open: false });
                  window.open(url, "_blank", "noopener,noreferrer");
                }}
              >
                <span>{title}</span>
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
        </CommandList>
      </CommandDialog>
    </>
  );
};
