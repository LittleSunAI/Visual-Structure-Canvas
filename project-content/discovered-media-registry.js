"use strict";
const {ContentDiscoveredTextRegistry}=require('./discovered-text-registry'),{resolveDiscoveredMedia}=require('./discovered-media');
// The same provisional receipt/ACK/CAS and drain boundary, with media source
// addressing instead of a text locator. No new execution loop or acceptance.
class ContentDiscoveredMediaRegistry extends ContentDiscoveredTextRegistry{
 get schemaVersion(){return 'ContentDiscoveredMedia.v1';}
 resolveMaterial({validateRead,...options}){return resolveDiscoveredMedia({...options,validate:validateRead});}
}
module.exports={ContentDiscoveredMediaRegistry};
