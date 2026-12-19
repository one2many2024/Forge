// bench edge case: an optional wildcard group matches zero segments and req.route.path is the declared path
'use strict'

var express = require('../')
  , request = require('supertest');

describe('req', function(){
  describe('.route', function(){
    it('should report an optional wildcard route path as declared', function(done){
      var app = express();

      app.get('/files{/*rest}', function(req, res){
        res.set('X-Route-Path', req.route.path);
        res.end(req.params.rest === undefined ? 'none' : req.params.rest.join('/'));
      });

      request(app)
      .get('/files')
      .expect('X-Route-Path', '/files{/*rest}')
      .expect(200, 'none', done)
    })
  })
})
