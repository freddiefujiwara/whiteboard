// Shared localized labels for the durable journal's operation states.
const labels=Object.freeze({
 local:'端末保存済・配信待ち',pending:'GAS受理・本反映待ち',
 conflict:'競合・下書き保留',committed:'配信済・確認中'
});
export function pendingLabel(status){
 return Object.hasOwn(labels,status)?labels[status]:'下書き保留';
}
