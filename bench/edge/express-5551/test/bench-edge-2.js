// bench edge case: the scheme check is case-insensitive for https too (mixed-case HtTpS://)
'use strict'

var express = require('../')
  , request = require('supertest');

describe('res', function(){
  describe('.location(url)', function(){
    it('should not encode a malformed mixed-case https url', function(done){
      var app = express();

      app.use(function(req, res){
        res.location('HtTpS://google.com\\@apple.com').end();
      });

      request(app)
      .get('/')
      .expect('Location', 'HtTpS://google.com\\@apple.com')
      .expect(200, done)
    })
  })
})
