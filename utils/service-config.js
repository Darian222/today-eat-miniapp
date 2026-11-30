// User builds always use this service. Development fixtures must explicitly
// inject their own configuration; saved addresses cannot override production.
module.exports = Object.freeze({
  baseUrl: 'https://admin.darianhome.cn',
  allowDevelopmentOverride: false
})
