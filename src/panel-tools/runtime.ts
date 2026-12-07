// 胡扯AI 定制：独立面板工具共享的主应用运行时。
// 工具包不得重复打包 React；Vite 构建把这些模块 external 到下面的唯一 URL。
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as JSXRuntime from "react/jsx-runtime";
import * as JSXDevRuntime from "react/jsx-dev-runtime";
import * as Lucide from "lucide-react";

const { useState, useEffect, useMemo, useCallback, useRef, useSyncExternalStore, createContext, useContext, memo, lazy, Suspense, Component, Fragment, createElement, forwardRef, useId, useLayoutEffect } = React;
const { jsx, jsxs } = JSXRuntime;
const { jsxDEV } = JSXDevRuntime;

export {
  useState, useEffect, useMemo, useCallback, useRef, useSyncExternalStore,
  createContext, useContext, memo, lazy, Suspense, Component, Fragment, createElement, forwardRef, useId, useLayoutEffect,
  jsx, jsxs, jsxDEV,
  React, ReactDOM, Lucide,
};
export * from "lucide-react";
export default React;
