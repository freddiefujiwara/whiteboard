import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
import {createUnifiedStageScreen} from './unified-stage-screen.mjs';
createUnifiedStageScreen({document,window,location,history,localStorage,sessionStorage,EventSource,ResizeObserver,Image,StaticCanvas,Rect,Textbox,Line,FabricImage,
 config:window.WHITEBOARD_UNIFIED_STAGE,fetch:window.fetch.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window)});
