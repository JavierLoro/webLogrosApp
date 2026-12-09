if (process.env.NODE_ENV === "development") {
  // shortcut: React Flight puede medir componentes abortados con end negativo; retirar al actualizar Next con react/react#37563 resuelto.
  performance.measure = new Proxy(performance.measure, {
    apply(target, receiver, args) {
      const [name, options] = args
      if (
        typeof name === "string" && name.startsWith("\u200b") &&
        options?.detail?.devtools?.trackGroup === "Server Components \u269b" &&
        typeof options.end === "number" && options.end < 0
      ) return
      return Reflect.apply(target, receiver, args)
    },
  })
}
