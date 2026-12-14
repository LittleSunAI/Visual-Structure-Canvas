'use strict';
// Compatibility for existing local callers; the main question button belongs to Help Center.
window.mainGuidedTour={start:context=>context?window.CanvasHelpCenter.begin(context):window.CanvasHelpCenter.open({tab:'learning'}),close:()=>window.CanvasHelpCenter.tour.close(),isActive:()=>window.CanvasHelpCenter.tour.isActive(),current:()=>window.CanvasHelpCenter.tour.current(),readProgress:()=>window.CanvasHelpCenter.tour.readProgress(),reset:context=>window.CanvasHelpCenter.tour.reset(context)};
