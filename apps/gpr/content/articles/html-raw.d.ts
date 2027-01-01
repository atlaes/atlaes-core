/** `import html from './x.html?raw'`: the file's text (rule in next.config.js). */
declare module '*.html?raw' {
  const text: string;
  export default text;
}
