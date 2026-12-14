'use strict';

const {nativeDialogText} = require('../localization/native-dialog-text');

const capabilityKeys = {
  'quick-write':'checkPermissionQuickWrite',
  'fix-campaign':'checkPermissionFixCampaign',
  command:'checkPermissionCommand',
  http:'checkPermissionHttp',
  visual:'checkPermissionVisual',
  'static-read':'checkPermissionStaticRead'
};

function permissionReviewSummary(session, grantType, grant, text = nativeDialogText()) {
  const capabilities = (grant.capabilities || [])
    .map(value => Object.hasOwn(capabilityKeys,value) ? text(capabilityKeys[value]) : value)
    .join(', ');
  const lines = [
    text('checkPermissionSession',{title:session.title || text('checkPermissionUnnamed')}),
    text('checkPermissionCapabilities',{capabilities:capabilities || text('checkPermissionNoCapabilities')})
  ];

  if (grantType === 'quick-write') {
    for (const item of session.pendingQuickMutations?.mutations || []) {
      const action = item.delete === true ? 'Delete' : item.expectedHash == null ? 'Create' : 'Modify';
      lines.push(text('checkPermission' + action,{path:item.path}));
    }
  }
  if (grantType === 'fix-campaign') {
    for (const step of session.fixPlan?.steps || []) {
      lines.push(text('checkPermissionStep',{title:step.title}));
      lines.push(text('checkPermissionWriteFiles',{paths:(step.writeSet || []).join(', ') || text('checkPermissionNoWriteFiles')}));
    }
  }
  if (grantType === 'dynamic-execution') {
    for (const method of session.dynamicPlan?.methods || []) {
      const title = method.title || method.criterionId || method.checkerId || method.method;
      lines.push(text('checkPermissionMethod',{title}));
      const command = method.commandDescriptor || method.command;
      if (command && typeof command === 'object') {
        lines.push(text('checkPermissionRunCommand',{
          executable:command.executable || command.executablePath || command.command || text('checkPermissionUnspecified'),
          args:(command.args || command.argv || []).map(value => JSON.stringify(String(value))).join(' ')
        }));
        lines.push(text('checkPermissionWorkingFolder',{path:command.cwd || text('checkPermissionProjectFolder')}));
      }
      if (method.timeoutMs) lines.push(text('checkPermissionTimeout',{milliseconds:method.timeoutMs}));
    }
  }
  const endpoints = (grant.endpoints || []).join(', ') || text('checkPermissionNoNetwork');
  lines.push(text('checkPermissionAddresses',{endpoints}));
  if (grant.sideEffects?.length) lines.push(text('checkPermissionSideEffects',{actions:grant.sideEffects.join(', ')}));
  lines.push(text('checkPermissionDisclaimer'));
  return lines.join('\n');
}

module.exports = {permissionReviewSummary};
