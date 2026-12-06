// react-dom is here for the web build only (react-native-web); this app uses one function from it.
declare module "react-dom" {
  export function createPortal(children: import("react").ReactNode, container: Element): import("react").ReactNode;
}
