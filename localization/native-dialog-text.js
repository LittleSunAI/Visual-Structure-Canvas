'use strict';

const defaults = require('./native-dialog-texts.json');

function nativeDialogText(service) {
  let catalog;
  try {
    catalog = service?.bundle().catalog;
  } catch {
    // Keep the system dialog usable if the packaged locale catalog is unreadable.
  }
  return (name, args = {}) => {
    const key = 'nativeDialog.' + name;
    const fallback = defaults[key]?.[0];
    if (typeof fallback !== 'string') throw Error('Unknown native dialog caption: ' + key);
    const template = catalog?.[key] || fallback;
    return template.replace(/\{([A-Za-z][\w]*)\}/gu, (_slot, name) => {
      if (!Object.hasOwn(args, name)) throw Error('Missing native dialog parameter: ' + name);
      return String(args[name]);
    });
  };
}

module.exports = {nativeDialogText};
