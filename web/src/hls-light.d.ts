// hls.js ships its "light" build (no subtitles, alternate audio, or DRM) without a
// separate declaration; it has the same API as the full build.
declare module 'hls.js/light' {
  import Hls from 'hls.js';
  export default Hls;
}
