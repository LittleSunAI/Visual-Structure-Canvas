"use strict";
// A renderer JSON flag cannot bypass native queue admission/control.
const NATIVE_QUEUE_CONTROL=Symbol("project-check-native-queue-control");
module.exports={NATIVE_QUEUE_CONTROL};
