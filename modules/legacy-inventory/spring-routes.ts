// Extracts Spring MVC routes and the views, redirects and repositories each handler reaches.
// SPDX-FileCopyrightText: Copyright (c) 2026 Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
import { annotationStrings, annotationValue, literalExpression, splitTop, stringConstants, type JavaClass, type JavaMethod } from "./spring-java.ts";

export type Route = { cls: JavaClass; method: JavaMethod; verb: string; path: string };
const verbs: Record<string, string> = { GetMapping: "GET", PostMapping: "POST", PutMapping: "PUT", DeleteMapping: "DELETE", PatchMapping: "PATCH" };
export const isController = (cls: JavaClass) => cls.annotations.some(item => item.name === "Controller" || item.name === "RestController");

const joinPath = (prefix: string, path: string) => {
  const joined = `/${prefix}/${path}`.replace(/\/+/g, "/");
  return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
};

/** Returns the comparable form of a route path: variables become `{}` and the query is dropped. */
export const pathPattern = (path: string) => joinPath("", path.split("?")[0]!).split("/").map(part => /\{[^}]*\}/.test(part) ? "{}" : part).join("/");

/** Returns the HTTP routes declared by a controller class. */
export function controllerRoutes(cls: JavaClass): Route[] {
  const mapping = cls.annotations.find(item => item.name === "RequestMapping");
  const prefixes = mapping ? annotationStrings(mapping.args, "value", "path") : [];
  const routes: Route[] = [];
  for (const method of cls.methods) {
    for (const annotation of method.annotations) {
      const verb = verbs[annotation.name];
      if (!verb && annotation.name !== "RequestMapping") continue;
      const requested = verb ? [verb] : [...(annotationValue(annotation.args, "method")?.matchAll(/RequestMethod\.(\w+)|\b(GET|POST|PUT|DELETE|PATCH)\b/g) ?? [])]
        .map(match => (match[1] ?? match[2])!);
      const paths = annotationStrings(annotation.args, "value", "path");
      for (const requestVerb of requested.length ? requested : ["GET"])
        for (const prefix of prefixes.length ? prefixes : [""]) for (const path of paths.length ? paths : [""])
          routes.push({ cls, method, verb: requestVerb, path: joinPath(prefix, path) });
    }
  }
  return routes;
}

/** Returns true when a handler writes its response body instead of naming a view. */
export const writesBody = (cls: JavaClass, method: JavaMethod) =>
  cls.annotations.some(item => item.name === "RestController") || method.annotations.some(item => item.name === "ResponseBody");

/** Returns the view names, redirect patterns and forward patterns a handler can return, following helper methods of its class. */
export function handlerTargets(cls: JavaClass, method: JavaMethod) {
  const constants = stringConstants(cls);
  const targets = { views: new Set<string>(), redirects: new Set<string>(), forwards: new Set<string>() };
  const seen = new Set<JavaMethod>();
  const add = (expression: string, depth: number) => {
    const call = /^(\w+)\s*\(/.exec(expression.trim());
    const helper = call && cls.methods.find(item => item.name === call[1] && item.body);
    if (helper && depth < 3) {
      visit(helper, depth + 1);
      const names = splitTop(helper.params).map(param => param.trim().split(/\s+/).at(-1));
      const args = splitTop(expression.trim().slice(expression.indexOf("(") + 1, expression.lastIndexOf(")")));
      for (const returned of helper.body.matchAll(/\breturn\s+([A-Za-z_]\w*)\s*;/g)) {
        const position = names.indexOf(returned[1]);
        if (position >= 0 && args[position]) add(args[position]!, depth + 1);
      }
      return;
    }
    const value = literalExpression(expression, constants);
    if (value === undefined) return;
    if (value.startsWith("redirect:")) targets.redirects.add(value.slice("redirect:".length));
    else if (value.startsWith("forward:")) targets.forwards.add(value.slice("forward:".length));
    else if (/^[\w./-]+$/.test(value)) targets.views.add(value);
  };
  function visit(item: JavaMethod, depth: number) {
    if (seen.has(item)) return;
    seen.add(item);
    for (const match of item.body.matchAll(/\breturn\s+([^;]+);/g)) add(match[1]!, depth);
    for (const match of item.body.matchAll(/new\s+ModelAndView\s*\(\s*([^,)]+)/g)) add(match[1]!, depth);
    for (const match of item.body.matchAll(/\bsetViewName\s*\(\s*([^)]+)\)/g)) add(match[1]!, depth);
  }
  visit(method, 0);
  return targets;
}

/** Returns the methods a handler reaches: itself, the class's @ModelAttribute methods and the helpers they call. */
export function reachableMethods(cls: JavaClass, method: JavaMethod) {
  const reached = new Set<JavaMethod>([method, ...cls.methods.filter(item => item.annotations.some(annotation => annotation.name === "ModelAttribute"))]);
  for (const item of reached) for (const other of cls.methods)
    if (other.body && !reached.has(other) && new RegExp(`\\b${other.name}\\s*\\(`).test(item.body.replace(/"(?:\\.|[^"\\])*"/g, '""'))) reached.add(other);
  return [...reached];
}
