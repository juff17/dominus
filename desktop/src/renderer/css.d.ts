// A stylesheet imported into the renderer comes as its text (build.mjs's
// loader), for codethemes.ts to scope before it goes in the page.
declare module '*.css' {
  const text: string
  export default text
}
