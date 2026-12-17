// bench edge case: an ordinary absolute URL still has unsafe path characters encoded and existing escapes kept
'use strict'

var express = require('../')
  , request = require('supertest');

describe('res', function(){
  describe('.location(url)', function(){
    it('should encode an ordinary absolute url path', function(done){
      var app = express();

      app.use(function(req, res){
        res.location('http://example.com/a b/%20c').end();
      });

      request(app)
      .get('/')
      .expect('Location', 'http://example.com/a%20b/%20c')
      .expect(200, done)
    })
  })
})
