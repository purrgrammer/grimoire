import { createContext, useContext } from "react";

/**
 * The id of the window a viewer is rendered in, or `null` outside one.
 * Provided by `WindowRenderer`.
 */
export const WindowIdContext = createContext<string | null>(null);

export const useWindowId = () => useContext(WindowIdContext);
