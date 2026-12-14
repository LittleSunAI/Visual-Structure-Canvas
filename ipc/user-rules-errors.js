'use strict';

const entries = require('../context-delivery/user-rules/error-data');
const messages = new Map(entries.map(entry => [entry.text, entry]));

function localizableRuleErrors(handler) {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      const entry = messages.get(error?.message);
      if (!entry || entry.code !== (error.code ?? null)) throw error;
      return {ruleError: {code: entry.code, message: error.message}};
    }
  };
}

module.exports = {localizableRuleErrors};
