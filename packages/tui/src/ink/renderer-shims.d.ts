import type {} from 'react';
import type {} from 'react/jsx-runtime';

interface InkIntrinsicElements {
  'ink-box': any;
  'ink-text': any;
  'ink-link': any;
  'ink-image': any;
  'ink-raw': any;
  'ink-raw-ansi': any;
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements extends InkIntrinsicElements {}
  }
}

declare module 'react/jsx-runtime' {
  namespace JSX {
    interface IntrinsicElements extends InkIntrinsicElements {}
  }
}
